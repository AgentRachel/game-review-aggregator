-- =====================================================================
-- 02_moderation_schema.sql
-- Game Review Aggregator - Team 03 - CS 3354 Fall 2026
-- User Content Moderation subsystem (MySQL 8.0.16+)
--
-- Traces to (P2 document):
--   FR-08  moderators remove reviews that violate the rules
--   FR-09  users report / flag reviews, comments and lists
--   UC-16/17/18  Report a List / Review / Comment      (sp_report_content)
--   UC-19  Review Flagged Content                      (sp_moderation_queue, sp_moderate_content)
--   UC-20  Ban Account                                 (sp_ban_user / sp_unban_user)
--   QAS-03 / QR-03 / ADR-03  server-side authorization: every moderator-only
--          procedure checks fn_is_active_moderator() and refuses (SQLSTATE 45000)
--   Risk R1  keyword auto-flagging / quarantine before publication
--   Risk R3  queue ordered by priority (quarantined first, most reports first)
--   Risk R5  scope kept to approve / reject / flag only
--
-- Depends on: users, game_reviews, lists, comments  (see 01_core_stubs.sql)
-- Design notes:
--   * No existing table is altered. Content with NO row in
--     content_moderation_status is treated as PUBLISHED.
--   * "Reportable content" is one of review / comment / list. Each target
--     table has its own nullable FK column (real referential integrity)
--     and a CHECK guarantees exactly one is set.
--   * moderation_actions is an append-only audit log (UPDATE/DELETE blocked).
--   * Application code should call the procedures, and the DB account used
--     by the app should NOT have direct write access to moderator_* tables.
-- =====================================================================

USE game_review_aggregator;

-- ---------------------------------------------------------------------
-- 1. Moderator roles (authorization source of truth)
-- ---------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS moderators (
  user_id    BIGINT UNSIGNED NOT NULL,
  role       ENUM('MODERATOR','ADMIN') NOT NULL DEFAULT 'MODERATOR',
  granted_by BIGINT UNSIGNED NULL,
  granted_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  revoked_at TIMESTAMP NULL,
  PRIMARY KEY (user_id),
  CONSTRAINT fk_mod_user    FOREIGN KEY (user_id)    REFERENCES users (user_id) ON DELETE CASCADE,
  CONSTRAINT fk_mod_granter FOREIGN KEY (granted_by) REFERENCES users (user_id) ON DELETE SET NULL
) ENGINE=InnoDB;

-- ---------------------------------------------------------------------
-- 2. User reports (FR-09, UC-16/17/18)
-- ---------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS content_reports (
  report_id   BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  reporter_id BIGINT UNSIGNED NOT NULL,
  review_id   BIGINT UNSIGNED NULL,
  comment_id  BIGINT UNSIGNED NULL,
  list_id     BIGINT UNSIGNED NULL,
  target_type ENUM('REVIEW','COMMENT','LIST') AS (
      CASE WHEN review_id IS NOT NULL THEN 'REVIEW'
           WHEN comment_id IS NOT NULL THEN 'COMMENT'
           ELSE 'LIST' END) VIRTUAL,
  target_key  VARCHAR(40) AS (
      CONCAT(CASE WHEN review_id IS NOT NULL THEN 'REVIEW:'
                  WHEN comment_id IS NOT NULL THEN 'COMMENT:'
                  ELSE 'LIST:' END,
             COALESCE(review_id, comment_id, list_id))) VIRTUAL,
  reason_code ENUM('SPAM','HARASSMENT','HATE_SPEECH','SPOILERS','INAPPROPRIATE','OFF_TOPIC','OTHER')
              NOT NULL DEFAULT 'OTHER',
  details     VARCHAR(1000) NULL,
  status      ENUM('OPEN','RESOLVED','DISMISSED') NOT NULL DEFAULT 'OPEN',
  created_at  TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  resolved_at TIMESTAMP NULL,
  resolved_by BIGINT UNSIGNED NULL,
  PRIMARY KEY (report_id),
  UNIQUE KEY uq_report_once_per_user (reporter_id, target_key),   -- one report per user per item
  KEY idx_reports_target_status (target_key, status),
  KEY idx_reports_status_created (status, created_at),
  CONSTRAINT fk_rep_reporter FOREIGN KEY (reporter_id) REFERENCES users (user_id) ON DELETE CASCADE,
  CONSTRAINT fk_rep_review   FOREIGN KEY (review_id)   REFERENCES game_reviews (review_id) ON DELETE CASCADE,
  CONSTRAINT fk_rep_comment  FOREIGN KEY (comment_id)  REFERENCES comments (comment_id)    ON DELETE CASCADE,
  CONSTRAINT fk_rep_list     FOREIGN KEY (list_id)     REFERENCES lists (list_id)          ON DELETE CASCADE,
  CONSTRAINT fk_rep_resolver FOREIGN KEY (resolved_by) REFERENCES users (user_id)          ON DELETE SET NULL,
  CONSTRAINT ck_rep_one_target
    CHECK ((review_id IS NOT NULL) + (comment_id IS NOT NULL) + (list_id IS NOT NULL) = 1)
) ENGINE=InnoDB;

-- ---------------------------------------------------------------------
-- 3. Moderation state of a piece of content
--    (no row = PUBLISHED)
-- ---------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS content_moderation_status (
  status_id   BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  review_id   BIGINT UNSIGNED NULL,
  comment_id  BIGINT UNSIGNED NULL,
  list_id     BIGINT UNSIGNED NULL,
  target_type ENUM('REVIEW','COMMENT','LIST') AS (
      CASE WHEN review_id IS NOT NULL THEN 'REVIEW'
           WHEN comment_id IS NOT NULL THEN 'COMMENT'
           ELSE 'LIST' END) VIRTUAL,
  target_key  VARCHAR(40) AS (
      CONCAT(CASE WHEN review_id IS NOT NULL THEN 'REVIEW:'
                  WHEN comment_id IS NOT NULL THEN 'COMMENT:'
                  ELSE 'LIST:' END,
             COALESCE(review_id, comment_id, list_id))) VIRTUAL,
  status      ENUM('PUBLISHED','FLAGGED','QUARANTINED','REMOVED') NOT NULL DEFAULT 'PUBLISHED',
  updated_by  BIGINT UNSIGNED NULL,          -- NULL = automatic (keyword filter / report)
  updated_at  TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (status_id),
  UNIQUE KEY uq_status_target (target_key),
  KEY idx_status_status (status),
  CONSTRAINT fk_ms_review  FOREIGN KEY (review_id)  REFERENCES game_reviews (review_id) ON DELETE CASCADE,
  CONSTRAINT fk_ms_comment FOREIGN KEY (comment_id) REFERENCES comments (comment_id)    ON DELETE CASCADE,
  CONSTRAINT fk_ms_list    FOREIGN KEY (list_id)    REFERENCES lists (list_id)          ON DELETE CASCADE,
  CONSTRAINT fk_ms_updater FOREIGN KEY (updated_by) REFERENCES users (user_id)          ON DELETE SET NULL,
  CONSTRAINT ck_ms_one_target
    CHECK ((review_id IS NOT NULL) + (comment_id IS NOT NULL) + (list_id IS NOT NULL) = 1)
) ENGINE=InnoDB;

-- ---------------------------------------------------------------------
-- 4. Account bans (UC-20)
-- ---------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS account_bans (
  ban_id     BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  user_id    BIGINT UNSIGNED NOT NULL,
  banned_by  BIGINT UNSIGNED NULL,
  reason     VARCHAR(500) NOT NULL,
  banned_at  TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  expires_at TIMESTAMP NULL,                 -- NULL = permanent
  lifted_at  TIMESTAMP NULL,
  lifted_by  BIGINT UNSIGNED NULL,
  PRIMARY KEY (ban_id),
  KEY idx_bans_user (user_id, lifted_at),
  CONSTRAINT fk_ban_user   FOREIGN KEY (user_id)   REFERENCES users (user_id) ON DELETE CASCADE,
  CONSTRAINT fk_ban_by     FOREIGN KEY (banned_by) REFERENCES users (user_id) ON DELETE SET NULL,
  CONSTRAINT fk_ban_lifter FOREIGN KEY (lifted_by) REFERENCES users (user_id) ON DELETE SET NULL
) ENGINE=InnoDB;

-- ---------------------------------------------------------------------
-- 5. Keyword filter (Risk R1: auto-flag / quarantine before publication)
-- ---------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS blocked_keywords (
  keyword_id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  keyword    VARCHAR(100) NOT NULL,
  action     ENUM('FLAG','QUARANTINE') NOT NULL DEFAULT 'FLAG',
  is_active  BOOLEAN NOT NULL DEFAULT TRUE,
  PRIMARY KEY (keyword_id),
  UNIQUE KEY uq_keyword (keyword)
) ENGINE=InnoDB;

-- ---------------------------------------------------------------------
-- 6. Append-only audit log of every moderation decision
-- ---------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS moderation_actions (
  action_id      BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  moderator_id   BIGINT UNSIGNED NULL,       -- NULL = automatic system action
  action_type    ENUM('AUTO_FLAG','AUTO_QUARANTINE','APPROVE','REJECT',
                      'BAN','UNBAN','GRANT_ROLE','REVOKE_ROLE') NOT NULL,
  review_id      BIGINT UNSIGNED NULL,
  comment_id     BIGINT UNSIGNED NULL,
  list_id        BIGINT UNSIGNED NULL,
  target_user_id BIGINT UNSIGNED NULL,
  reason         VARCHAR(500) NULL,
  created_at     TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (action_id),
  KEY idx_actions_mod (moderator_id, created_at),
  KEY idx_actions_target_user (target_user_id),
  CONSTRAINT fk_act_mod     FOREIGN KEY (moderator_id)   REFERENCES users (user_id) ON DELETE SET NULL,
  CONSTRAINT fk_act_review  FOREIGN KEY (review_id)      REFERENCES game_reviews (review_id) ON DELETE SET NULL,
  CONSTRAINT fk_act_comment FOREIGN KEY (comment_id)     REFERENCES comments (comment_id)    ON DELETE SET NULL,
  CONSTRAINT fk_act_list    FOREIGN KEY (list_id)        REFERENCES lists (list_id)          ON DELETE SET NULL,
  CONSTRAINT fk_act_tuser   FOREIGN KEY (target_user_id) REFERENCES users (user_id)          ON DELETE SET NULL
) ENGINE=InnoDB;

DELIMITER $$

DROP TRIGGER IF EXISTS trg_actions_no_update $$
CREATE TRIGGER trg_actions_no_update BEFORE UPDATE ON moderation_actions
FOR EACH ROW
BEGIN
  SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'moderation_actions is append-only';
END $$

DROP TRIGGER IF EXISTS trg_actions_no_delete $$
CREATE TRIGGER trg_actions_no_delete BEFORE DELETE ON moderation_actions
FOR EACH ROW
BEGIN
  SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'moderation_actions is append-only';
END $$

-- ---------------------------------------------------------------------
-- 7. Authorization helpers (server-side checks, ADR-03)
-- ---------------------------------------------------------------------
DROP FUNCTION IF EXISTS fn_is_active_moderator $$
CREATE FUNCTION fn_is_active_moderator(p_user_id BIGINT UNSIGNED)
RETURNS BOOLEAN
READS SQL DATA
BEGIN
  RETURN EXISTS (SELECT 1 FROM moderators
                 WHERE user_id = p_user_id AND revoked_at IS NULL)
         AND NOT fn_is_banned(p_user_id);
END $$

DROP FUNCTION IF EXISTS fn_is_active_admin $$
CREATE FUNCTION fn_is_active_admin(p_user_id BIGINT UNSIGNED)
RETURNS BOOLEAN
READS SQL DATA
BEGIN
  RETURN EXISTS (SELECT 1 FROM moderators
                 WHERE user_id = p_user_id AND role = 'ADMIN' AND revoked_at IS NULL)
         AND NOT fn_is_banned(p_user_id);
END $$

DROP FUNCTION IF EXISTS fn_is_banned $$
CREATE FUNCTION fn_is_banned(p_user_id BIGINT UNSIGNED)
RETURNS BOOLEAN
READS SQL DATA
BEGIN
  RETURN EXISTS (SELECT 1 FROM account_bans
                 WHERE user_id = p_user_id
                   AND lifted_at IS NULL
                   AND (expires_at IS NULL OR expires_at > NOW()));
END $$

-- Returns 'QUARANTINE', 'FLAG' or NULL for a piece of text (Risk R1)
DROP FUNCTION IF EXISTS fn_keyword_action $$
CREATE FUNCTION fn_keyword_action(p_text TEXT)
RETURNS VARCHAR(12)
READS SQL DATA
BEGIN
  DECLARE v_q INT DEFAULT 0;
  DECLARE v_f INT DEFAULT 0;
  IF p_text IS NULL OR p_text = '' THEN
    RETURN NULL;
  END IF;
  SELECT COALESCE(SUM(action = 'QUARANTINE'), 0), COALESCE(SUM(action = 'FLAG'), 0)
    INTO v_q, v_f
    FROM blocked_keywords
   WHERE is_active AND LOCATE(LOWER(keyword), LOWER(p_text)) > 0;
  IF v_q > 0 THEN RETURN 'QUARANTINE'; END IF;
  IF v_f > 0 THEN RETURN 'FLAG'; END IF;
  RETURN NULL;
END $$

-- ---------------------------------------------------------------------
-- 8. Report content (FR-09; UC-16 list, UC-17 review, UC-18 comment)
--    p_type: 'REVIEW' | 'COMMENT' | 'LIST'
-- ---------------------------------------------------------------------
DROP PROCEDURE IF EXISTS sp_report_content $$
CREATE PROCEDURE sp_report_content(
  IN p_reporter_id BIGINT UNSIGNED,
  IN p_type        VARCHAR(10),
  IN p_target_id   BIGINT UNSIGNED,
  IN p_reason_code VARCHAR(20),
  IN p_details     VARCHAR(1000))
BEGIN
  DECLARE v_review  BIGINT UNSIGNED DEFAULT NULL;
  DECLARE v_comment BIGINT UNSIGNED DEFAULT NULL;
  DECLARE v_list    BIGINT UNSIGNED DEFAULT NULL;

  DECLARE EXIT HANDLER FOR 1062   -- duplicate report
  BEGIN
    ROLLBACK;
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'You have already reported this content';
  END;
  DECLARE EXIT HANDLER FOR 1452   -- FK failure: reporter or content missing
  BEGIN
    ROLLBACK;
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'Reporter or reported content not found';
  END;

  IF p_reporter_id IS NULL OR p_target_id IS NULL THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'Reporter and target are required';
  END IF;
  IF fn_is_banned(p_reporter_id) THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'Banned accounts cannot report content';
  END IF;

  CASE UPPER(p_type)
    WHEN 'REVIEW'  THEN SET v_review  = p_target_id;
    WHEN 'COMMENT' THEN SET v_comment = p_target_id;
    WHEN 'LIST'    THEN SET v_list    = p_target_id;
    ELSE SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'Invalid content type';
  END CASE;

  START TRANSACTION;

  INSERT INTO content_reports (reporter_id, review_id, comment_id, list_id, reason_code, details)
  VALUES (p_reporter_id, v_review, v_comment, v_list,
          COALESCE(NULLIF(UPPER(p_reason_code), ''), 'OTHER'), p_details);

  -- Content becomes FLAGGED (still visible) so it shows up for moderators.
  -- Already FLAGGED / QUARANTINED / REMOVED items keep their stronger state.
  INSERT INTO content_moderation_status (review_id, comment_id, list_id, status)
  VALUES (v_review, v_comment, v_list, 'FLAGGED')
  ON DUPLICATE KEY UPDATE status = IF(status = 'PUBLISHED', 'FLAGGED', status);

  COMMIT;
END $$

-- ---------------------------------------------------------------------
-- 9. Moderator queue (UC-19, Risk R3): quarantined first, then most reports
-- ---------------------------------------------------------------------
DROP PROCEDURE IF EXISTS sp_moderation_queue $$
CREATE PROCEDURE sp_moderation_queue(
  IN p_actor_id BIGINT UNSIGNED,
  IN p_limit    INT,
  IN p_offset   INT)
BEGIN
  IF NOT fn_is_active_moderator(p_actor_id) THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'Not authorized: moderator role required';
  END IF;

  SELECT s.target_type,
         COALESCE(s.review_id, s.comment_id, s.list_id) AS target_id,
         s.status,
         COALESCE(r.user_id, c.user_id, l.user_id)      AS author_id,
         LEFT(COALESCE(r.review_text, c.body, l.list_title), 200) AS content_preview,
         COUNT(cr.report_id)                            AS open_reports,
         MIN(cr.created_at)                             AS first_reported_at
    FROM content_moderation_status s
    LEFT JOIN game_reviews r ON r.review_id  = s.review_id
    LEFT JOIN comments     c ON c.comment_id = s.comment_id
    LEFT JOIN lists        l ON l.list_id    = s.list_id
    LEFT JOIN content_reports cr
           ON cr.target_key = s.target_key AND cr.status = 'OPEN'
   WHERE s.status IN ('QUARANTINED', 'FLAGGED')
   GROUP BY s.status_id, s.target_type, s.review_id, s.comment_id, s.list_id,
            s.status, r.user_id, c.user_id, l.user_id,
            r.review_text, c.body, l.list_title
   ORDER BY (s.status = 'QUARANTINED') DESC, open_reports DESC, first_reported_at ASC
   LIMIT p_limit OFFSET p_offset;
END $$

-- ---------------------------------------------------------------------
-- 10. Moderator decision (FR-08 / UC-19)
--     p_decision: 'APPROVE' -> PUBLISHED, reports DISMISSED
--                 'REJECT'  -> REMOVED,   reports RESOLVED
-- ---------------------------------------------------------------------
DROP PROCEDURE IF EXISTS sp_moderate_content $$
CREATE PROCEDURE sp_moderate_content(
  IN p_actor_id  BIGINT UNSIGNED,
  IN p_type      VARCHAR(10),
  IN p_target_id BIGINT UNSIGNED,
  IN p_decision  VARCHAR(10),
  IN p_reason    VARCHAR(500))
BEGIN
  DECLARE v_review  BIGINT UNSIGNED DEFAULT NULL;
  DECLARE v_comment BIGINT UNSIGNED DEFAULT NULL;
  DECLARE v_list    BIGINT UNSIGNED DEFAULT NULL;
  DECLARE v_new_status VARCHAR(12);
  DECLARE v_report_status VARCHAR(10);
  DECLARE v_key VARCHAR(40);

  DECLARE EXIT HANDLER FOR 1452
  BEGIN
    ROLLBACK;
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'Content not found';
  END;

  IF NOT fn_is_active_moderator(p_actor_id) THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'Not authorized: moderator role required';
  END IF;

  CASE UPPER(p_type)
    WHEN 'REVIEW'  THEN SET v_review  = p_target_id, v_key = CONCAT('REVIEW:',  p_target_id);
    WHEN 'COMMENT' THEN SET v_comment = p_target_id, v_key = CONCAT('COMMENT:', p_target_id);
    WHEN 'LIST'    THEN SET v_list    = p_target_id, v_key = CONCAT('LIST:',    p_target_id);
    ELSE SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'Invalid content type';
  END CASE;

  CASE UPPER(p_decision)
    WHEN 'APPROVE' THEN SET v_new_status = 'PUBLISHED', v_report_status = 'DISMISSED';
    WHEN 'REJECT'  THEN SET v_new_status = 'REMOVED',   v_report_status = 'RESOLVED';
    ELSE SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'Decision must be APPROVE or REJECT';
  END CASE;

  START TRANSACTION;

  INSERT INTO content_moderation_status (review_id, comment_id, list_id, status, updated_by)
  VALUES (v_review, v_comment, v_list, v_new_status, p_actor_id)
  ON DUPLICATE KEY UPDATE status = VALUES(status), updated_by = VALUES(updated_by);

  UPDATE content_reports
     SET status = v_report_status, resolved_at = NOW(), resolved_by = p_actor_id
   WHERE target_key = v_key AND status = 'OPEN';

  INSERT INTO moderation_actions (moderator_id, action_type, review_id, comment_id, list_id, reason)
  VALUES (p_actor_id, UPPER(p_decision), v_review, v_comment, v_list, p_reason);

  COMMIT;
END $$

-- ---------------------------------------------------------------------
-- 11. Ban / unban accounts (UC-20)
-- ---------------------------------------------------------------------
DROP PROCEDURE IF EXISTS sp_ban_user $$
CREATE PROCEDURE sp_ban_user(
  IN p_actor_id  BIGINT UNSIGNED,
  IN p_user_id   BIGINT UNSIGNED,
  IN p_reason    VARCHAR(500),
  IN p_expires_at TIMESTAMP)             -- NULL = permanent
BEGIN
  DECLARE EXIT HANDLER FOR 1452
  BEGIN
    ROLLBACK;
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'User not found';
  END;

  IF NOT fn_is_active_moderator(p_actor_id) THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'Not authorized: moderator role required';
  END IF;
  IF p_actor_id = p_user_id THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'You cannot ban your own account';
  END IF;
  IF EXISTS (SELECT 1 FROM moderators WHERE user_id = p_user_id AND revoked_at IS NULL) THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'Moderators must have their role revoked before being banned';
  END IF;
  IF p_reason IS NULL OR p_reason = '' THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'A reason is required';
  END IF;
  IF fn_is_banned(p_user_id) THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'User is already banned';
  END IF;

  START TRANSACTION;
  INSERT INTO account_bans (user_id, banned_by, reason, expires_at)
  VALUES (p_user_id, p_actor_id, p_reason, p_expires_at);
  INSERT INTO moderation_actions (moderator_id, action_type, target_user_id, reason)
  VALUES (p_actor_id, 'BAN', p_user_id, p_reason);
  COMMIT;
END $$

DROP PROCEDURE IF EXISTS sp_unban_user $$
CREATE PROCEDURE sp_unban_user(
  IN p_actor_id BIGINT UNSIGNED,
  IN p_user_id  BIGINT UNSIGNED,
  IN p_reason   VARCHAR(500))
BEGIN
  IF NOT fn_is_active_moderator(p_actor_id) THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'Not authorized: moderator role required';
  END IF;
  IF NOT fn_is_banned(p_user_id) THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'User is not currently banned';
  END IF;

  START TRANSACTION;
  UPDATE account_bans
     SET lifted_at = NOW(), lifted_by = p_actor_id
   WHERE user_id = p_user_id AND lifted_at IS NULL;
  INSERT INTO moderation_actions (moderator_id, action_type, target_user_id, reason)
  VALUES (p_actor_id, 'UNBAN', p_user_id, p_reason);
  COMMIT;
END $$

-- ---------------------------------------------------------------------
-- 12. Role management (ADMIN only)
--     Bootstrap the very first admin with a manual INSERT into moderators.
-- ---------------------------------------------------------------------
DROP PROCEDURE IF EXISTS sp_grant_moderator $$
CREATE PROCEDURE sp_grant_moderator(
  IN p_actor_id BIGINT UNSIGNED,
  IN p_user_id  BIGINT UNSIGNED,
  IN p_role     VARCHAR(10))
BEGIN
  DECLARE EXIT HANDLER FOR 1452
  BEGIN
    ROLLBACK;
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'User not found';
  END;

  IF NOT fn_is_active_admin(p_actor_id) THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'Not authorized: admin role required';
  END IF;
  IF UPPER(p_role) NOT IN ('MODERATOR', 'ADMIN') THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'Role must be MODERATOR or ADMIN';
  END IF;
  IF fn_is_banned(p_user_id) THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'Cannot grant a role to a banned user';
  END IF;

  START TRANSACTION;
  INSERT INTO moderators (user_id, role, granted_by)
  VALUES (p_user_id, UPPER(p_role), p_actor_id)
  ON DUPLICATE KEY UPDATE role = VALUES(role), granted_by = VALUES(granted_by),
                          granted_at = CURRENT_TIMESTAMP, revoked_at = NULL;
  INSERT INTO moderation_actions (moderator_id, action_type, target_user_id, reason)
  VALUES (p_actor_id, 'GRANT_ROLE', p_user_id, UPPER(p_role));
  COMMIT;
END $$

DROP PROCEDURE IF EXISTS sp_revoke_moderator $$
CREATE PROCEDURE sp_revoke_moderator(
  IN p_actor_id BIGINT UNSIGNED,
  IN p_user_id  BIGINT UNSIGNED)
BEGIN
  IF NOT fn_is_active_admin(p_actor_id) THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'Not authorized: admin role required';
  END IF;
  IF p_actor_id = p_user_id THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'Admins cannot revoke their own role';
  END IF;

  START TRANSACTION;
  UPDATE moderators SET revoked_at = NOW()
   WHERE user_id = p_user_id AND revoked_at IS NULL;
  INSERT INTO moderation_actions (moderator_id, action_type, target_user_id)
  VALUES (p_actor_id, 'REVOKE_ROLE', p_user_id);
  COMMIT;
END $$

-- ---------------------------------------------------------------------
-- 13. Automatic keyword filter (Risk R1)
--     Fires after new content is inserted; quarantines or flags it.
-- ---------------------------------------------------------------------
DROP TRIGGER IF EXISTS trg_reviews_keyword_filter $$
CREATE TRIGGER trg_reviews_keyword_filter AFTER INSERT ON game_reviews
FOR EACH ROW
BEGIN
  DECLARE v_action VARCHAR(12);
  SET v_action = fn_keyword_action(NEW.review_text);
  IF v_action IS NOT NULL THEN
    INSERT INTO content_moderation_status (review_id, status)
    VALUES (NEW.review_id, IF(v_action = 'QUARANTINE', 'QUARANTINED', 'FLAGGED'));
    INSERT INTO moderation_actions (action_type, review_id, reason)
    VALUES (IF(v_action = 'QUARANTINE', 'AUTO_QUARANTINE', 'AUTO_FLAG'), NEW.review_id, 'Keyword filter');
  END IF;
END $$

DROP TRIGGER IF EXISTS trg_comments_keyword_filter $$
CREATE TRIGGER trg_comments_keyword_filter AFTER INSERT ON comments
FOR EACH ROW
BEGIN
  DECLARE v_action VARCHAR(12);
  SET v_action = fn_keyword_action(NEW.body);
  IF v_action IS NOT NULL THEN
    INSERT INTO content_moderation_status (comment_id, status)
    VALUES (NEW.comment_id, IF(v_action = 'QUARANTINE', 'QUARANTINED', 'FLAGGED'));
    INSERT INTO moderation_actions (action_type, comment_id, reason)
    VALUES (IF(v_action = 'QUARANTINE', 'AUTO_QUARANTINE', 'AUTO_FLAG'), NEW.comment_id, 'Keyword filter');
  END IF;
END $$

DROP TRIGGER IF EXISTS trg_lists_keyword_filter $$
CREATE TRIGGER trg_lists_keyword_filter AFTER INSERT ON lists
FOR EACH ROW
BEGIN
  DECLARE v_action VARCHAR(12);
  SET v_action = fn_keyword_action(NEW.list_title);
  IF v_action IS NOT NULL THEN
    INSERT INTO content_moderation_status (list_id, status)
    VALUES (NEW.list_id, IF(v_action = 'QUARANTINE', 'QUARANTINED', 'FLAGGED'));
    INSERT INTO moderation_actions (action_type, list_id, reason)
    VALUES (IF(v_action = 'QUARANTINE', 'AUTO_QUARANTINE', 'AUTO_FLAG'), NEW.list_id, 'Keyword filter');
  END IF;
END $$

DELIMITER ;

-- ---------------------------------------------------------------------
-- 14. Public-facing views: use these instead of the base tables so that
--     QUARANTINED and REMOVED content never reaches the Web UI.
--     FLAGGED content stays visible until a moderator decides.
-- ---------------------------------------------------------------------
CREATE OR REPLACE VIEW v_visible_reviews AS
SELECT r.*
  FROM game_reviews r
  LEFT JOIN content_moderation_status s ON s.review_id = r.review_id
 WHERE COALESCE(s.status, 'PUBLISHED') IN ('PUBLISHED', 'FLAGGED');

CREATE OR REPLACE VIEW v_visible_comments AS
SELECT c.*
  FROM comments c
  LEFT JOIN content_moderation_status s ON s.comment_id = c.comment_id
 WHERE COALESCE(s.status, 'PUBLISHED') IN ('PUBLISHED', 'FLAGGED');

CREATE OR REPLACE VIEW v_visible_lists AS
SELECT l.*
  FROM lists l
  LEFT JOIN content_moderation_status s ON s.list_id = l.list_id
 WHERE COALESCE(s.status, 'PUBLISHED') IN ('PUBLISHED', 'FLAGGED');

CREATE OR REPLACE VIEW v_active_bans AS
SELECT ban_id, user_id, banned_by, reason, banned_at, expires_at
  FROM account_bans
 WHERE lifted_at IS NULL AND (expires_at IS NULL OR expires_at > NOW());

-- Starter keywords (edit freely)
INSERT IGNORE INTO blocked_keywords (keyword, action) VALUES
  ('free money',    'QUARANTINE'),
  ('click here',    'FLAG'),
  ('buy followers', 'QUARANTINE');
