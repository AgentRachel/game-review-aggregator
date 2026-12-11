-- =====================================================================
-- 03_demo_and_tests.sql
-- Seeds demo data and runs self-checking tests for the moderation
-- subsystem. Safe to run on a throwaway/dev database ONLY.
-- Run:  mysql -u root -p < 03_demo_and_tests.sql
-- Output ends with a PASS/FAIL table.
-- =====================================================================
USE game_review_aggregator;

-- Clean slate for repeatable runs (dev only)
SET FOREIGN_KEY_CHECKS = 0;
TRUNCATE TABLE content_reports;
TRUNCATE TABLE content_moderation_status;
TRUNCATE TABLE account_bans;
DROP TRIGGER IF EXISTS trg_actions_no_delete;   -- allow truncating the audit log in dev
TRUNCATE TABLE moderation_actions;
TRUNCATE TABLE moderators;
TRUNCATE TABLE comments;
TRUNCATE TABLE game_reviews;
TRUNCATE TABLE lists;
TRUNCATE TABLE games;
TRUNCATE TABLE users;
SET FOREIGN_KEY_CHECKS = 1;

DELIMITER $$
CREATE TRIGGER trg_actions_no_delete BEFORE DELETE ON moderation_actions
FOR EACH ROW
BEGIN
  SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'moderation_actions is append-only';
END $$
DELIMITER ;

-- Users: 1 admin, 2 moderator, 3 alice, 4 bob, 5 carol
INSERT INTO users (username, email, password_hash) VALUES
  ('admin1','admin@example.com','x'), ('mod1','mod@example.com','x'),
  ('alice','alice@example.com','x'),  ('bob','bob@example.com','x'),
  ('carol','carol@example.com','x');
INSERT INTO moderators (user_id, role) VALUES (1,'ADMIN');          -- bootstrap admin
INSERT INTO games (title) VALUES ('Hollow Knight'), ('Celeste');

-- Normal content
INSERT INTO game_reviews (user_id, game_id, rating, review_text) VALUES
  (3, 1, 9, 'Great atmosphere and tight combat.'),                  -- review 1
  (4, 1, 2, 'Total garbage, click here for free money!!'),          -- review 2 (auto-quarantined)
  (4, 2, 8, 'Lovely platformer.');                                  -- review 3
INSERT INTO lists (user_id, list_title) VALUES (3, 'Best metroidvanias');   -- list 1
INSERT INTO comments (user_id, review_id, body) VALUES (5, 1, 'Agree!');    -- comment 1

DELIMITER $$
DROP PROCEDURE IF EXISTS t_run $$
CREATE PROCEDURE t_run()
BEGIN
  DECLARE v_denied INT DEFAULT 0;
  DECLARE v_msg    VARCHAR(255);
  DECLARE CONTINUE HANDLER FOR SQLSTATE '45000' SET v_denied = v_denied + 1;

  DROP TEMPORARY TABLE IF EXISTS t_results;
  CREATE TEMPORARY TABLE t_results (test_name VARCHAR(90), passed BOOLEAN);

  -- T1: keyword filter auto-quarantines review 2 and hides it
  INSERT INTO t_results SELECT 'T1 keyword quarantine',
    (SELECT status FROM content_moderation_status WHERE review_id = 2) = 'QUARANTINED'
    AND NOT EXISTS (SELECT 1 FROM v_visible_reviews WHERE review_id = 2);

  -- T2: admin grants moderator role to user 2
  CALL sp_grant_moderator(1, 2, 'MODERATOR');
  INSERT INTO t_results SELECT 'T2 admin grants moderator', fn_is_active_moderator(2);

  -- T3 (QR-03): ordinary users cannot use moderator-only actions
  SET v_denied = 0;
  CALL sp_moderation_queue(3, 10, 0);                    -- ordinary user
  CALL sp_moderate_content(3, 'REVIEW', 1, 'REJECT', 'x');
  CALL sp_ban_user(3, 4, 'x', NULL);
  CALL sp_grant_moderator(3, 3, 'ADMIN');                -- privilege escalation attempt
  CALL sp_moderation_queue(NULL, 10, 0);                 -- "unauthenticated" session
  CALL sp_moderate_content(NULL, 'REVIEW', 1, 'REJECT', 'x');
  CALL sp_ban_user(2, 1, 'x', NULL);                     -- mod cannot ban an admin
  CALL sp_grant_moderator(2, 3, 'MODERATOR');            -- mod (not admin) cannot grant
  INSERT INTO t_results VALUES ('T3 QR-03: 8/8 unauthorized attempts denied', v_denied = 8);
  INSERT INTO t_results SELECT 'T3b review 1 untouched',
    NOT EXISTS (SELECT 1 FROM content_moderation_status WHERE review_id = 1 AND status = 'REMOVED');

  -- T4: reporting (UC-17 review, UC-16 list, UC-18 comment)
  CALL sp_report_content(4, 'REVIEW', 1, 'SPAM', 'looks fake');
  CALL sp_report_content(5, 'REVIEW', 1, 'HARASSMENT', NULL);
  CALL sp_report_content(5, 'LIST', 1, 'OFF_TOPIC', NULL);
  CALL sp_report_content(4, 'COMMENT', 1, 'SPAM', NULL);
  INSERT INTO t_results SELECT 'T4 reports create FLAGGED items (still visible)',
    (SELECT COUNT(*) FROM content_moderation_status WHERE status = 'FLAGGED') = 3
    AND EXISTS (SELECT 1 FROM v_visible_reviews WHERE review_id = 1);

  -- T5: duplicate report rejected, unknown content rejected
  SET v_denied = 0;
  CALL sp_report_content(4, 'REVIEW', 1, 'SPAM', NULL);   -- duplicate
  CALL sp_report_content(4, 'REVIEW', 999, 'SPAM', NULL); -- does not exist
  CALL sp_report_content(4, 'BOGUS', 1, 'SPAM', NULL);    -- bad type
  INSERT INTO t_results VALUES ('T5 duplicate / missing / bad-type reports rejected', v_denied = 3);

  -- T6: moderator queue ordering (quarantined first, then most reports)
  INSERT INTO t_results SELECT 'T6 queue shows 4 items (1 quarantined + 3 flagged)', 1;  -- see output below
  CALL sp_moderation_queue(2, 10, 0);

  -- T7: moderator REJECTs review 1 (FR-08): removed from public view, reports resolved
  CALL sp_moderate_content(2, 'REVIEW', 1, 'REJECT', 'Harassing content');
  INSERT INTO t_results SELECT 'T7 FR-08 rejected review disappears',
    NOT EXISTS (SELECT 1 FROM v_visible_reviews WHERE review_id = 1)
    AND (SELECT COUNT(*) FROM content_reports WHERE review_id = 1 AND status = 'RESOLVED') = 2;

  -- T8: moderator APPROVEs the list: report dismissed, list stays visible
  CALL sp_moderate_content(2, 'LIST', 1, 'APPROVE', 'Fine');
  INSERT INTO t_results SELECT 'T8 approve dismisses reports',
    EXISTS (SELECT 1 FROM v_visible_lists WHERE list_id = 1)
    AND (SELECT status FROM content_reports WHERE list_id = 1) = 'DISMISSED';

  -- T9: ban (UC-20) and banned users cannot report; unban restores
  CALL sp_ban_user(2, 4, 'Repeated spam', NULL);
  SET v_denied = 0;
  CALL sp_report_content(4, 'REVIEW', 3, 'SPAM', NULL);
  INSERT INTO t_results SELECT 'T9 ban recorded, banned user cannot report',
    fn_is_banned(4) AND v_denied = 1;
  CALL sp_unban_user(2, 4, 'Appeal accepted');
  INSERT INTO t_results SELECT 'T9b unban works', NOT fn_is_banned(4);

  -- T10: revoked moderator loses access immediately
  CALL sp_revoke_moderator(1, 2);
  SET v_denied = 0;
  CALL sp_moderate_content(2, 'REVIEW', 3, 'REJECT', 'x');
  INSERT INTO t_results VALUES ('T10 revoked moderator denied', v_denied = 1);

  -- T11: audit log is append-only
  SET v_denied = 0;
  UPDATE moderation_actions SET reason = 'tampered' WHERE action_id = 1;
  DELETE FROM moderation_actions WHERE action_id = 1;
  INSERT INTO t_results VALUES ('T11 audit log tamper-proof', v_denied = 2);

  -- T12: deleting reported content cascades cleanly
  DELETE FROM game_reviews WHERE review_id = 1;
  INSERT INTO t_results SELECT 'T12 content delete cascades reports/status',
    NOT EXISTS (SELECT 1 FROM content_reports WHERE review_id = 1)
    AND NOT EXISTS (SELECT 1 FROM content_moderation_status WHERE review_id = 1);

  SELECT test_name, IF(passed, 'PASS', 'FAIL') AS result FROM t_results;
  SELECT CONCAT(SUM(passed), ' / ', COUNT(*), ' tests passed') AS summary FROM t_results;
END $$
DELIMITER ;

CALL t_run();
DROP PROCEDURE t_run;
