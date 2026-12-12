-- =====================================================================
-- Game Review Aggregator - Internal account management (MySQL 8.0.16+)
--
-- Run ONCE on a database that was created with an earlier copy of
-- mysql_game_review_aggregator.sql (before the account management
-- subsystem was added). Fresh installs of the current schema already
-- contain everything below, so do not run this on them.
--
--   mysql -u <admin user> -p game_review_aggregator < account_management_migration.sql
--
-- Nothing here deletes data. Existing Users rows become 'active'.
-- =====================================================================

-- ---------------------------------------------------------------------
-- Users: account status (UC-08 sign-in is refused for suspended
-- accounts) and security timestamps.
-- ---------------------------------------------------------------------
ALTER TABLE Users
    ADD COLUMN account_status      VARCHAR(20)  NOT NULL DEFAULT 'active' AFTER `role`,
    ADD COLUMN status_reason       VARCHAR(500) NULL AFTER account_status,
    ADD COLUMN password_changed_at TIMESTAMP    NULL DEFAULT NULL,
    ADD COLUMN last_login_at       TIMESTAMP    NULL DEFAULT NULL,
    ADD CONSTRAINT chk_users_status CHECK (account_status IN ('active', 'suspended'));

-- ---------------------------------------------------------------------
-- UserSessions: server-side sign-in sessions. Only a SHA-256 hash of
-- the browser token is stored, so a copy of this table cannot be used
-- to sign in. Sessions survive server restarts and can be revoked.
-- ---------------------------------------------------------------------
CREATE TABLE UserSessions (
    session_hash CHAR(64)     NOT NULL,
    user_id      INT UNSIGNED NOT NULL,
    created_at   TIMESTAMP    NOT NULL DEFAULT CURRENT_TIMESTAMP,
    expires_at   TIMESTAMP    NOT NULL,
    user_agent   VARCHAR(255) NULL,
    PRIMARY KEY (session_hash),
    KEY idx_sessions_user (user_id),
    KEY idx_sessions_expires (expires_at),
    CONSTRAINT fk_sessions_user FOREIGN KEY (user_id) REFERENCES Users (user_id) ON DELETE CASCADE
) ENGINE=InnoDB;

-- ---------------------------------------------------------------------
-- AccountEvents: security and administration history for an account
-- (registration, password/email changes, role changes, suspensions).
-- actor_id is who performed the action; NULL once that account is gone.
-- ---------------------------------------------------------------------
CREATE TABLE AccountEvents (
    event_id   INT UNSIGNED NOT NULL AUTO_INCREMENT,
    user_id    INT UNSIGNED NOT NULL,
    actor_id   INT UNSIGNED NULL,
    event_type VARCHAR(30)  NOT NULL,
    detail     VARCHAR(500) NULL,
    created_at TIMESTAMP    NOT NULL DEFAULT CURRENT_TIMESTAMP,
    PRIMARY KEY (event_id),
    KEY idx_accountevents_user (user_id, created_at),
    KEY idx_accountevents_actor (actor_id),
    CONSTRAINT fk_accountevents_user  FOREIGN KEY (user_id)  REFERENCES Users (user_id) ON DELETE CASCADE,
    CONSTRAINT fk_accountevents_actor FOREIGN KEY (actor_id) REFERENCES Users (user_id) ON DELETE SET NULL
) ENGINE=InnoDB;
