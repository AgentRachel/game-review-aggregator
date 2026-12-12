-- =====================================================================
-- Game Review Aggregator - PostgreSQL schema
-- Usage:
--   createdb game_review_aggregator
--   psql -d game_review_aggregator -f psql_game_review_aggregator.sql
-- =====================================================================

BEGIN;

-- Clean re-run support (drops in dependency order)
DROP TABLE IF EXISTS Reports         CASCADE;
DROP TABLE IF EXISTS Comments        CASCADE;
DROP TABLE IF EXISTS Likes           CASCADE;
DROP TABLE IF EXISTS UserGameStatus  CASCADE;
DROP TABLE IF EXISTS ListGames       CASCADE;
DROP TABLE IF EXISTS Lists           CASCADE;
DROP TABLE IF EXISTS ExternalReviews CASCADE;
DROP TABLE IF EXISTS ReviewSources   CASCADE;
DROP TABLE IF EXISTS Reviews         CASCADE;
DROP TABLE IF EXISTS GamePlatforms   CASCADE;
DROP TABLE IF EXISTS GameGenres      CASCADE;
DROP TABLE IF EXISTS Platforms       CASCADE;
DROP TABLE IF EXISTS Genres          CASCADE;
DROP TABLE IF EXISTS GameLikes       CASCADE;
DROP TABLE IF EXISTS Games           CASCADE;
DROP TABLE IF EXISTS AccountEvents   CASCADE;
DROP TABLE IF EXISTS UserSessions    CASCADE;
DROP TABLE IF EXISTS Users           CASCADE;

-- ---------------------------------------------------------------------
-- 1. Users
-- ---------------------------------------------------------------------
CREATE TABLE Users (
    user_id       INTEGER GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    username      VARCHAR(50)  NOT NULL UNIQUE,
    email         VARCHAR(255) NOT NULL UNIQUE,
    password_hash VARCHAR(255) NOT NULL,
    role          VARCHAR(20)  NOT NULL DEFAULT 'user',
    account_status      VARCHAR(20)  NOT NULL DEFAULT 'active',
    status_reason       VARCHAR(500),
    created_at    TIMESTAMP    NOT NULL DEFAULT CURRENT_TIMESTAMP,
    password_changed_at TIMESTAMP,
    last_login_at       TIMESTAMP,
    CONSTRAINT chk_users_role CHECK (role IN ('user', 'moderator', 'admin')),
    CONSTRAINT chk_users_status CHECK (account_status IN ('active', 'suspended'))
);

-- 1a. UserSessions (account management; stores SHA-256 of the session token)
CREATE TABLE UserSessions (
    session_hash CHAR(64)     PRIMARY KEY,
    user_id      INTEGER      NOT NULL REFERENCES Users (user_id) ON DELETE CASCADE,
    created_at   TIMESTAMP    NOT NULL DEFAULT CURRENT_TIMESTAMP,
    expires_at   TIMESTAMP    NOT NULL,
    user_agent   VARCHAR(255)
);
CREATE INDEX idx_sessions_user ON UserSessions (user_id);
CREATE INDEX idx_sessions_expires ON UserSessions (expires_at);

-- 1b. AccountEvents (account management: security and admin history)
CREATE TABLE AccountEvents (
    event_id   INTEGER GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    user_id    INTEGER      NOT NULL REFERENCES Users (user_id) ON DELETE CASCADE,
    actor_id   INTEGER      REFERENCES Users (user_id) ON DELETE SET NULL,
    event_type VARCHAR(30)  NOT NULL,
    detail     VARCHAR(500),
    created_at TIMESTAMP    NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX idx_accountevents_user ON AccountEvents (user_id, created_at);

-- ---------------------------------------------------------------------
-- 2. Games
-- ---------------------------------------------------------------------
CREATE TABLE Games (
    game_id      INTEGER GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    title        VARCHAR(255) NOT NULL,
    description  TEXT,
    release_date DATE,
    developer    VARCHAR(255),
    publisher    VARCHAR(255),
    image_url    VARCHAR(500),
    external_id  VARCHAR(100)          -- e.g., Steam app ID
);

CREATE UNIQUE INDEX uq_games_external_id ON Games (external_id)
    WHERE external_id IS NOT NULL;
CREATE INDEX idx_games_title ON Games (title);

-- ---------------------------------------------------------------------
-- 2a. GameLikes (UC-03)
-- ---------------------------------------------------------------------
CREATE TABLE GameLikes (
    user_id    INTEGER NOT NULL REFERENCES Users (user_id) ON DELETE CASCADE,
    game_id    INTEGER NOT NULL REFERENCES Games (game_id) ON DELETE CASCADE,
    created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    PRIMARY KEY (user_id, game_id)
);
CREATE INDEX idx_gamelikes_game ON GameLikes (game_id);

-- ---------------------------------------------------------------------
-- 3. Genres
-- ---------------------------------------------------------------------
CREATE TABLE Genres (
    genre_id   INTEGER GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    genre_name VARCHAR(100) NOT NULL UNIQUE
);

-- ---------------------------------------------------------------------
-- 4. Platforms
-- ---------------------------------------------------------------------
CREATE TABLE Platforms (
    platform_id   INTEGER GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    platform_name VARCHAR(100) NOT NULL UNIQUE
);

-- ---------------------------------------------------------------------
-- 5. GameGenres (M:N)
-- ---------------------------------------------------------------------
CREATE TABLE GameGenres (
    game_id  INTEGER NOT NULL REFERENCES Games (game_id)   ON DELETE CASCADE,
    genre_id INTEGER NOT NULL REFERENCES Genres (genre_id) ON DELETE CASCADE,
    PRIMARY KEY (game_id, genre_id)
);
CREATE INDEX idx_gamegenres_genre ON GameGenres (genre_id);

-- ---------------------------------------------------------------------
-- 6. GamePlatforms (M:N)
-- ---------------------------------------------------------------------
CREATE TABLE GamePlatforms (
    game_id     INTEGER NOT NULL REFERENCES Games (game_id)         ON DELETE CASCADE,
    platform_id INTEGER NOT NULL REFERENCES Platforms (platform_id) ON DELETE CASCADE,
    PRIMARY KEY (game_id, platform_id)
);
CREATE INDEX idx_gameplatforms_platform ON GamePlatforms (platform_id);

-- ---------------------------------------------------------------------
-- 7. Reviews (user-submitted)
--    Rating range 0-10 (DECIMAL(3,1) so that 10.0 fits; the original
--    DECIMAL(2,1) tops out at 9.9). Adjust the CHECK if your team
--    picks a different scale.
-- ---------------------------------------------------------------------
CREATE TABLE Reviews (
    review_id    INTEGER GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    user_id      INTEGER      NOT NULL REFERENCES Users (user_id) ON DELETE CASCADE,
    game_id      INTEGER      NOT NULL REFERENCES Games (game_id) ON DELETE CASCADE,
    rating       DECIMAL(3,1) NOT NULL,
    review_text  TEXT,
    created_at   TIMESTAMP    NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at   TIMESTAMP    NOT NULL DEFAULT CURRENT_TIMESTAMP,
    is_published BOOLEAN      NOT NULL DEFAULT TRUE,
    CONSTRAINT chk_reviews_rating CHECK (rating >= 0 AND rating <= 10),
    CONSTRAINT uq_reviews_user_game UNIQUE (user_id, game_id)  -- one review per user per game
);
CREATE INDEX idx_reviews_game ON Reviews (game_id);
CREATE INDEX idx_reviews_user ON Reviews (user_id);

-- ---------------------------------------------------------------------
-- 8. ReviewSources
-- ---------------------------------------------------------------------
CREATE TABLE ReviewSources (
    source_id   INTEGER GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    source_name VARCHAR(100) NOT NULL UNIQUE,
    source_url  VARCHAR(500)
);

-- ---------------------------------------------------------------------
-- 9. ExternalReviews
-- ---------------------------------------------------------------------
CREATE TABLE ExternalReviews (
    external_review_id INTEGER GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    game_id            INTEGER      NOT NULL REFERENCES Games (game_id)            ON DELETE CASCADE,
    source_id          INTEGER      NOT NULL REFERENCES ReviewSources (source_id)  ON DELETE CASCADE,
    external_id        VARCHAR(255),
    rating             DECIMAL(5,2),         -- stored on a 0-100 scale
    review_text        TEXT,
    published_at       TIMESTAMP,
    review_url         VARCHAR(500),
    CONSTRAINT uq_extreviews_source_extid UNIQUE (source_id, external_id)
);
CREATE INDEX idx_extreviews_game   ON ExternalReviews (game_id);
CREATE INDEX idx_extreviews_source ON ExternalReviews (source_id);

-- ---------------------------------------------------------------------
-- 10. Lists
-- ---------------------------------------------------------------------
CREATE TABLE Lists (
    list_id     INTEGER GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    user_id     INTEGER      NOT NULL REFERENCES Users (user_id) ON DELETE CASCADE,
    list_name   VARCHAR(100) NOT NULL,
    description TEXT,
    created_at  TIMESTAMP    NOT NULL DEFAULT CURRENT_TIMESTAMP,
    is_public   BOOLEAN      NOT NULL DEFAULT TRUE
);
CREATE INDEX idx_lists_user ON Lists (user_id);

-- ---------------------------------------------------------------------
-- 11. ListGames (M:N)
-- ---------------------------------------------------------------------
CREATE TABLE ListGames (
    list_id    INTEGER   NOT NULL REFERENCES Lists (list_id) ON DELETE CASCADE,
    game_id    INTEGER   NOT NULL REFERENCES Games (game_id) ON DELETE CASCADE,
    date_added TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
    PRIMARY KEY (list_id, game_id)
);
CREATE INDEX idx_listgames_game ON ListGames (game_id);

-- ---------------------------------------------------------------------
-- 12. Likes (on a review OR a list, never both)
-- ---------------------------------------------------------------------
CREATE TABLE Likes (
    like_id    INTEGER GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    user_id    INTEGER   NOT NULL REFERENCES Users (user_id)     ON DELETE CASCADE,
    review_id  INTEGER            REFERENCES Reviews (review_id) ON DELETE CASCADE,
    list_id    INTEGER            REFERENCES Lists (list_id)     ON DELETE CASCADE,
    created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT chk_likes_one_target
        CHECK ((review_id IS NOT NULL)::int + (list_id IS NOT NULL)::int = 1)
);
-- A user can like a given review / list only once
CREATE UNIQUE INDEX uq_likes_user_review ON Likes (user_id, review_id) WHERE review_id IS NOT NULL;
CREATE UNIQUE INDEX uq_likes_user_list   ON Likes (user_id, list_id)   WHERE list_id   IS NOT NULL;

-- ---------------------------------------------------------------------
-- 13. Comments (on a review OR a list)
-- ---------------------------------------------------------------------
CREATE TABLE Comments (
    comment_id   INTEGER GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    user_id      INTEGER   NOT NULL REFERENCES Users (user_id)     ON DELETE CASCADE,
    review_id    INTEGER            REFERENCES Reviews (review_id) ON DELETE CASCADE,
    list_id      INTEGER            REFERENCES Lists (list_id)     ON DELETE CASCADE,
    comment_text TEXT      NOT NULL,
    created_at   TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT chk_comments_one_target
        CHECK ((review_id IS NOT NULL)::int + (list_id IS NOT NULL)::int = 1)
);
CREATE INDEX idx_comments_review ON Comments (review_id) WHERE review_id IS NOT NULL;
CREATE INDEX idx_comments_list   ON Comments (list_id)   WHERE list_id   IS NOT NULL;

-- ---------------------------------------------------------------------
-- 14. Reports (on a review, comment, OR list)
-- ---------------------------------------------------------------------
CREATE TABLE Reports (
    report_id   INTEGER GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    reporter_id INTEGER     NOT NULL REFERENCES Users (user_id)       ON DELETE CASCADE,
    review_id   INTEGER              REFERENCES Reviews (review_id)   ON DELETE CASCADE,
    comment_id  INTEGER              REFERENCES Comments (comment_id) ON DELETE CASCADE,
    list_id     INTEGER              REFERENCES Lists (list_id)       ON DELETE CASCADE,
    reason      TEXT        NOT NULL,
    status      VARCHAR(20) NOT NULL DEFAULT 'pending',
    created_at  TIMESTAMP   NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT chk_reports_status CHECK (status IN ('pending', 'reviewed', 'resolved', 'dismissed')),
    CONSTRAINT chk_reports_one_target
        CHECK ((review_id IS NOT NULL)::int
             + (comment_id IS NOT NULL)::int
             + (list_id IS NOT NULL)::int = 1)
);
CREATE INDEX idx_reports_status ON Reports (status);

-- ---------------------------------------------------------------------
-- 15. UserGameStatus
-- ---------------------------------------------------------------------
CREATE TABLE UserGameStatus (
    status_id  INTEGER GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    user_id    INTEGER     NOT NULL REFERENCES Users (user_id) ON DELETE CASCADE,
    game_id    INTEGER     NOT NULL REFERENCES Games (game_id) ON DELETE CASCADE,
    status     VARCHAR(20) NOT NULL DEFAULT 'Not Played',
    updated_at TIMESTAMP   NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT chk_ugs_status CHECK (status IN ('Playing', 'Played', 'Not Played')),
    CONSTRAINT uq_ugs_user_game UNIQUE (user_id, game_id)
);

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
-- Example: aggregate rating computed on the fly (not stored in Games)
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

COMMIT;
