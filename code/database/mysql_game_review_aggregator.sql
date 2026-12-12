-- =====================================================================
-- Game Review Aggregator - MySQL 8.0.16+ schema
-- Usage:
--   mysql -u <user> -p < mysql_game_review_aggregator.sql
-- =====================================================================

DROP DATABASE IF EXISTS game_review_aggregator;
CREATE DATABASE game_review_aggregator
    CHARACTER SET utf8mb4
    COLLATE utf8mb4_0900_ai_ci;
USE game_review_aggregator;

-- ---------------------------------------------------------------------
-- 1. Users
-- ---------------------------------------------------------------------
CREATE TABLE Users (
    user_id       INT UNSIGNED NOT NULL AUTO_INCREMENT,
    username      VARCHAR(50)  NOT NULL,
    email         VARCHAR(255) NOT NULL,
    password_hash VARCHAR(255) NOT NULL,
    `role`        VARCHAR(20)  NOT NULL DEFAULT 'user',
    account_status      VARCHAR(20)  NOT NULL DEFAULT 'active',  -- account management: active | suspended
    status_reason       VARCHAR(500) NULL,
    created_at    TIMESTAMP    NOT NULL DEFAULT CURRENT_TIMESTAMP,
    password_changed_at TIMESTAMP    NULL DEFAULT NULL,
    last_login_at       TIMESTAMP    NULL DEFAULT NULL,
    PRIMARY KEY (user_id),
    UNIQUE KEY uq_users_username (username),
    UNIQUE KEY uq_users_email (email),
    CONSTRAINT chk_users_role CHECK (`role` IN ('user', 'moderator', 'admin')),
    CONSTRAINT chk_users_status CHECK (account_status IN ('active', 'suspended'))
) ENGINE=InnoDB;

-- ---------------------------------------------------------------------
-- 1a. UserSessions (account management: server-side sign-in sessions;
--     only a SHA-256 hash of the browser token is stored)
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
-- 1b. AccountEvents (account management: security and admin history)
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

-- ---------------------------------------------------------------------
-- 2. Games
-- ---------------------------------------------------------------------
CREATE TABLE Games (
    game_id      INT UNSIGNED NOT NULL AUTO_INCREMENT,
    title        VARCHAR(255) NOT NULL,
    description  TEXT,
    release_date DATE,
    developer    VARCHAR(255),
    publisher    VARCHAR(255),
    image_url    VARCHAR(500),
    external_id  VARCHAR(100),               -- e.g., Steam app ID
    PRIMARY KEY (game_id),
    UNIQUE KEY uq_games_external_id (external_id),   -- multiple NULLs are allowed
    KEY idx_games_title (title)
) ENGINE=InnoDB;

-- ---------------------------------------------------------------------
-- 2a. GameLikes (UC-03)
-- ---------------------------------------------------------------------
CREATE TABLE GameLikes (
    user_id    INT UNSIGNED NOT NULL,
    game_id    INT UNSIGNED NOT NULL,
    created_at TIMESTAMP    NOT NULL DEFAULT CURRENT_TIMESTAMP,
    PRIMARY KEY (user_id, game_id),
    KEY idx_gamelikes_game (game_id),
    CONSTRAINT fk_gamelikes_user FOREIGN KEY (user_id) REFERENCES Users (user_id) ON DELETE CASCADE,
    CONSTRAINT fk_gamelikes_game FOREIGN KEY (game_id) REFERENCES Games (game_id) ON DELETE CASCADE
) ENGINE=InnoDB;

-- ---------------------------------------------------------------------
-- 3. Genres
-- ---------------------------------------------------------------------
CREATE TABLE Genres (
    genre_id   INT UNSIGNED NOT NULL AUTO_INCREMENT,
    genre_name VARCHAR(100) NOT NULL,
    PRIMARY KEY (genre_id),
    UNIQUE KEY uq_genres_name (genre_name)
) ENGINE=InnoDB;

-- ---------------------------------------------------------------------
-- 4. Platforms
-- ---------------------------------------------------------------------
CREATE TABLE Platforms (
    platform_id   INT UNSIGNED NOT NULL AUTO_INCREMENT,
    platform_name VARCHAR(100) NOT NULL,
    PRIMARY KEY (platform_id),
    UNIQUE KEY uq_platforms_name (platform_name)
) ENGINE=InnoDB;

-- ---------------------------------------------------------------------
-- 5. GameGenres (M:N)
-- ---------------------------------------------------------------------
CREATE TABLE GameGenres (
    game_id  INT UNSIGNED NOT NULL,
    genre_id INT UNSIGNED NOT NULL,
    PRIMARY KEY (game_id, genre_id),
    KEY idx_gamegenres_genre (genre_id),
    CONSTRAINT fk_gamegenres_game  FOREIGN KEY (game_id)  REFERENCES Games (game_id)   ON DELETE CASCADE,
    CONSTRAINT fk_gamegenres_genre FOREIGN KEY (genre_id) REFERENCES Genres (genre_id) ON DELETE CASCADE
) ENGINE=InnoDB;

-- ---------------------------------------------------------------------
-- 6. GamePlatforms (M:N)
-- ---------------------------------------------------------------------
CREATE TABLE GamePlatforms (
    game_id     INT UNSIGNED NOT NULL,
    platform_id INT UNSIGNED NOT NULL,
    PRIMARY KEY (game_id, platform_id),
    KEY idx_gameplatforms_platform (platform_id),
    CONSTRAINT fk_gameplatforms_game     FOREIGN KEY (game_id)     REFERENCES Games (game_id)         ON DELETE CASCADE,
    CONSTRAINT fk_gameplatforms_platform FOREIGN KEY (platform_id) REFERENCES Platforms (platform_id) ON DELETE CASCADE
) ENGINE=InnoDB;

-- ---------------------------------------------------------------------
-- 7. Reviews (user-submitted)
--    Rating range 0-10. DECIMAL(3,1) is used so 10.0 fits.
-- ---------------------------------------------------------------------
CREATE TABLE Reviews (
    review_id    INT UNSIGNED NOT NULL AUTO_INCREMENT,
    user_id      INT UNSIGNED NOT NULL,
    game_id      INT UNSIGNED NOT NULL,
    rating       DECIMAL(3,1) NOT NULL,
    review_text  TEXT,
    created_at   TIMESTAMP    NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at   TIMESTAMP    NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
    is_published BOOLEAN      NOT NULL DEFAULT TRUE,
    PRIMARY KEY (review_id),
    UNIQUE KEY uq_reviews_user_game (user_id, game_id),   -- one review per user per game
    KEY idx_reviews_game (game_id),
    CONSTRAINT fk_reviews_user FOREIGN KEY (user_id) REFERENCES Users (user_id) ON DELETE CASCADE,
    CONSTRAINT fk_reviews_game FOREIGN KEY (game_id) REFERENCES Games (game_id) ON DELETE CASCADE,
    CONSTRAINT chk_reviews_rating CHECK (rating >= 0 AND rating <= 10)
) ENGINE=InnoDB;

-- ---------------------------------------------------------------------
-- 8. ReviewSources
-- ---------------------------------------------------------------------
CREATE TABLE ReviewSources (
    source_id   INT UNSIGNED NOT NULL AUTO_INCREMENT,
    source_name VARCHAR(100) NOT NULL,
    source_url  VARCHAR(500),
    PRIMARY KEY (source_id),
    UNIQUE KEY uq_reviewsources_name (source_name)
) ENGINE=InnoDB;

-- ---------------------------------------------------------------------
-- 9. ExternalReviews
-- ---------------------------------------------------------------------
CREATE TABLE ExternalReviews (
    external_review_id INT UNSIGNED  NOT NULL AUTO_INCREMENT,
    game_id            INT UNSIGNED  NOT NULL,
    source_id          INT UNSIGNED  NOT NULL,
    external_id        VARCHAR(255),
    rating             DECIMAL(5,2),         -- stored on a 0-100 scale
    review_text        TEXT,
    published_at       TIMESTAMP     NULL DEFAULT NULL,
    review_url         VARCHAR(500),
    PRIMARY KEY (external_review_id),
    UNIQUE KEY uq_extreviews_source_extid (source_id, external_id),
    KEY idx_extreviews_game (game_id),
    CONSTRAINT fk_extreviews_game   FOREIGN KEY (game_id)   REFERENCES Games (game_id)           ON DELETE CASCADE,
    CONSTRAINT fk_extreviews_source FOREIGN KEY (source_id) REFERENCES ReviewSources (source_id) ON DELETE CASCADE
) ENGINE=InnoDB;

-- ---------------------------------------------------------------------
-- 10. Lists
-- ---------------------------------------------------------------------
CREATE TABLE Lists (
    list_id     INT UNSIGNED NOT NULL AUTO_INCREMENT,
    user_id     INT UNSIGNED NOT NULL,
    list_name   VARCHAR(100) NOT NULL,
    description TEXT,
    created_at  TIMESTAMP    NOT NULL DEFAULT CURRENT_TIMESTAMP,
    is_public   BOOLEAN      NOT NULL DEFAULT TRUE,
    PRIMARY KEY (list_id),
    KEY idx_lists_user (user_id),
    CONSTRAINT fk_lists_user FOREIGN KEY (user_id) REFERENCES Users (user_id) ON DELETE CASCADE
) ENGINE=InnoDB;

-- ---------------------------------------------------------------------
-- 11. ListGames (M:N)
-- ---------------------------------------------------------------------
CREATE TABLE ListGames (
    list_id    INT UNSIGNED NOT NULL,
    game_id    INT UNSIGNED NOT NULL,
    date_added TIMESTAMP    NOT NULL DEFAULT CURRENT_TIMESTAMP,
    PRIMARY KEY (list_id, game_id),
    KEY idx_listgames_game (game_id),
    CONSTRAINT fk_listgames_list FOREIGN KEY (list_id) REFERENCES Lists (list_id) ON DELETE CASCADE,
    CONSTRAINT fk_listgames_game FOREIGN KEY (game_id) REFERENCES Games (game_id) ON DELETE CASCADE
) ENGINE=InnoDB;

-- ---------------------------------------------------------------------
-- 12. Likes (on a review OR a list, never both)
--     NOTE: MySQL does not allow a CHECK constraint on a column that has
--     a CASCADE foreign key, so the "exactly one target" rule is
--     enforced with triggers (see the end of this script).
--     The UNIQUE keys stop duplicate likes (NULLs are ignored by MySQL
--     unique indexes, so they only apply to the populated target).
-- ---------------------------------------------------------------------
CREATE TABLE Likes (
    like_id    INT UNSIGNED NOT NULL AUTO_INCREMENT,
    user_id    INT UNSIGNED NOT NULL,
    review_id  INT UNSIGNED NULL,
    list_id    INT UNSIGNED NULL,
    created_at TIMESTAMP    NOT NULL DEFAULT CURRENT_TIMESTAMP,
    PRIMARY KEY (like_id),
    UNIQUE KEY uq_likes_user_review (user_id, review_id),
    UNIQUE KEY uq_likes_user_list   (user_id, list_id),
    KEY idx_likes_review (review_id),
    KEY idx_likes_list   (list_id),
    CONSTRAINT fk_likes_user   FOREIGN KEY (user_id)   REFERENCES Users (user_id)     ON DELETE CASCADE,
    CONSTRAINT fk_likes_review FOREIGN KEY (review_id) REFERENCES Reviews (review_id) ON DELETE CASCADE,
    CONSTRAINT fk_likes_list   FOREIGN KEY (list_id)   REFERENCES Lists (list_id)     ON DELETE CASCADE
) ENGINE=InnoDB;

-- ---------------------------------------------------------------------
-- 13. Comments (on a review OR a list)
-- ---------------------------------------------------------------------
CREATE TABLE Comments (
    comment_id   INT UNSIGNED NOT NULL AUTO_INCREMENT,
    user_id      INT UNSIGNED NOT NULL,
    review_id    INT UNSIGNED NULL,
    list_id      INT UNSIGNED NULL,
    comment_text TEXT         NOT NULL,
    created_at   TIMESTAMP    NOT NULL DEFAULT CURRENT_TIMESTAMP,
    PRIMARY KEY (comment_id),
    KEY idx_comments_user   (user_id),
    KEY idx_comments_review (review_id),
    KEY idx_comments_list   (list_id),
    CONSTRAINT fk_comments_user   FOREIGN KEY (user_id)   REFERENCES Users (user_id)     ON DELETE CASCADE,
    CONSTRAINT fk_comments_review FOREIGN KEY (review_id) REFERENCES Reviews (review_id) ON DELETE CASCADE,
    CONSTRAINT fk_comments_list   FOREIGN KEY (list_id)   REFERENCES Lists (list_id)     ON DELETE CASCADE
) ENGINE=InnoDB;

-- ---------------------------------------------------------------------
-- 14. Reports (on a review, comment, OR list)
-- ---------------------------------------------------------------------
CREATE TABLE Reports (
    report_id   INT UNSIGNED NOT NULL AUTO_INCREMENT,
    reporter_id INT UNSIGNED NOT NULL,
    review_id   INT UNSIGNED NULL,
    comment_id  INT UNSIGNED NULL,
    list_id     INT UNSIGNED NULL,
    reason      TEXT         NOT NULL,
    status      VARCHAR(20)  NOT NULL DEFAULT 'pending',
    created_at  TIMESTAMP    NOT NULL DEFAULT CURRENT_TIMESTAMP,
    PRIMARY KEY (report_id),
    KEY idx_reports_status   (status),
    KEY idx_reports_reporter (reporter_id),
    KEY idx_reports_review   (review_id),
    KEY idx_reports_comment  (comment_id),
    KEY idx_reports_list     (list_id),
    CONSTRAINT fk_reports_reporter FOREIGN KEY (reporter_id) REFERENCES Users (user_id)       ON DELETE CASCADE,
    CONSTRAINT fk_reports_review   FOREIGN KEY (review_id)   REFERENCES Reviews (review_id)   ON DELETE CASCADE,
    CONSTRAINT fk_reports_comment  FOREIGN KEY (comment_id)  REFERENCES Comments (comment_id) ON DELETE CASCADE,
    CONSTRAINT fk_reports_list     FOREIGN KEY (list_id)     REFERENCES Lists (list_id)       ON DELETE CASCADE,
    CONSTRAINT chk_reports_status CHECK (status IN ('pending', 'reviewed', 'resolved', 'dismissed'))
) ENGINE=InnoDB;

-- ---------------------------------------------------------------------
-- 15. UserGameStatus
-- ---------------------------------------------------------------------
CREATE TABLE UserGameStatus (
    status_id  INT UNSIGNED NOT NULL AUTO_INCREMENT,
    user_id    INT UNSIGNED NOT NULL,
    game_id    INT UNSIGNED NOT NULL,
    status     VARCHAR(20)  NOT NULL DEFAULT 'Not Played',
    updated_at TIMESTAMP    NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
    PRIMARY KEY (status_id),
    UNIQUE KEY uq_ugs_user_game (user_id, game_id),
    KEY idx_ugs_game (game_id),
    CONSTRAINT fk_ugs_user FOREIGN KEY (user_id) REFERENCES Users (user_id) ON DELETE CASCADE,
    CONSTRAINT fk_ugs_game FOREIGN KEY (game_id) REFERENCES Games (game_id) ON DELETE CASCADE,
    CONSTRAINT chk_ugs_status CHECK (status IN ('Playing', 'Played', 'Not Played'))
) ENGINE=InnoDB;

-- ---------------------------------------------------------------------
-- Seed data
-- ---------------------------------------------------------------------
INSERT INTO Genres (genre_name) VALUES
    ('RPG'), ('Adventure'), ('Simulation'), ('Strategy'),
    ('Action'), ('Shooter'), ('Puzzle'), ('Sports');

INSERT INTO Platforms (platform_name) VALUES
    ('PC'), ('PlayStation 5'), ('Xbox'), ('Nintendo Switch');

INSERT INTO ReviewSources (source_name, source_url) VALUES
    ('Steam', 'https://store.steampowered.com');

-- ---------------------------------------------------------------------
-- View: aggregate ratings computed on the fly (not stored in Games).
-- Averages are computed in separate subqueries so the user and
-- external review rows do not multiply each other in the join.
-- ---------------------------------------------------------------------
CREATE VIEW GameAggregateRatings AS
SELECT g.game_id,
       g.title,
       COALESCE(ur.review_count, 0) AS user_review_count,
       ur.avg_rating                AS avg_user_rating,
       COALESCE(er.review_count, 0) AS external_review_count,
       er.avg_rating                AS avg_external_rating,
       COALESCE(ur.review_count, 0) + COALESCE(er.valid_count, 0) AS combined_rating_count,
       ROUND((COALESCE(ur.rating_total, 0) + COALESCE(er.rating_total, 0) / 10.0) /
             NULLIF(COALESCE(ur.review_count, 0) + COALESCE(er.valid_count, 0), 0), 2) AS avg_combined_rating
FROM Games g
LEFT JOIN (
    SELECT game_id, COUNT(*) AS review_count, ROUND(AVG(rating), 2) AS avg_rating, SUM(rating) AS rating_total
    FROM Reviews
    WHERE is_published = TRUE
    GROUP BY game_id
) ur ON ur.game_id = g.game_id
LEFT JOIN (
    SELECT game_id, COUNT(rating) AS review_count, ROUND(AVG(rating), 2) AS avg_rating,
           COUNT(CASE WHEN rating BETWEEN 0 AND 100 THEN rating END) AS valid_count,
           SUM(CASE WHEN rating BETWEEN 0 AND 100 THEN rating END) AS rating_total
    FROM ExternalReviews
    GROUP BY game_id
) er ON er.game_id = g.game_id;

-- ---------------------------------------------------------------------
-- Triggers: enforce "exactly one target" on Likes, Comments, Reports
-- (run in the mysql client, which supports the DELIMITER command)
-- ---------------------------------------------------------------------
DELIMITER //

CREATE TRIGGER trg_likes_bi BEFORE INSERT ON Likes FOR EACH ROW
BEGIN
    IF (NEW.review_id IS NOT NULL) + (NEW.list_id IS NOT NULL) <> 1 THEN
        SIGNAL SQLSTATE '45000'
            SET MESSAGE_TEXT = 'A like must reference exactly one of review_id or list_id';
    END IF;
END//

CREATE TRIGGER trg_likes_bu BEFORE UPDATE ON Likes FOR EACH ROW
BEGIN
    IF (NEW.review_id IS NOT NULL) + (NEW.list_id IS NOT NULL) <> 1 THEN
        SIGNAL SQLSTATE '45000'
            SET MESSAGE_TEXT = 'A like must reference exactly one of review_id or list_id';
    END IF;
END//

CREATE TRIGGER trg_comments_bi BEFORE INSERT ON Comments FOR EACH ROW
BEGIN
    IF (NEW.review_id IS NOT NULL) + (NEW.list_id IS NOT NULL) <> 1 THEN
        SIGNAL SQLSTATE '45000'
            SET MESSAGE_TEXT = 'A comment must reference exactly one of review_id or list_id';
    END IF;
END//

CREATE TRIGGER trg_comments_bu BEFORE UPDATE ON Comments FOR EACH ROW
BEGIN
    IF (NEW.review_id IS NOT NULL) + (NEW.list_id IS NOT NULL) <> 1 THEN
        SIGNAL SQLSTATE '45000'
            SET MESSAGE_TEXT = 'A comment must reference exactly one of review_id or list_id';
    END IF;
END//

CREATE TRIGGER trg_reports_bi BEFORE INSERT ON Reports FOR EACH ROW
BEGIN
    IF (NEW.review_id IS NOT NULL) + (NEW.comment_id IS NOT NULL) + (NEW.list_id IS NOT NULL) <> 1 THEN
        SIGNAL SQLSTATE '45000'
            SET MESSAGE_TEXT = 'A report must reference exactly one of review_id, comment_id or list_id';
    END IF;
END//

CREATE TRIGGER trg_reports_bu BEFORE UPDATE ON Reports FOR EACH ROW
BEGIN
    IF (NEW.review_id IS NOT NULL) + (NEW.comment_id IS NOT NULL) + (NEW.list_id IS NOT NULL) <> 1 THEN
        SIGNAL SQLSTATE '45000'
            SET MESSAGE_TEXT = 'A report must reference exactly one of review_id, comment_id or list_id';
    END IF;
END//

DELIMITER ;
