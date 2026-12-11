-- =====================================================================
-- 01_core_stubs.sql   (OPTIONAL - delete when merging into the real schema)
-- Game Review Aggregator - Team 03 - CS 3354 Fall 2026
--
-- Minimal placeholder versions of the tables the Moderation Service
-- depends on (Data Repository, section 6.3 / domain model 5.1).
-- If your project already has users / game_reviews / lists / comments
-- tables, skip this file and adjust the foreign keys in
-- 02_moderation_schema.sql to match your real table and column names.
--
-- Requires MySQL 8.0.16+ (enforced CHECK constraints).
-- =====================================================================

CREATE DATABASE IF NOT EXISTS game_review_aggregator
  CHARACTER SET utf8mb4 COLLATE utf8mb4_0900_ai_ci;
USE game_review_aggregator;

CREATE TABLE IF NOT EXISTS users (
  user_id        BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  username       VARCHAR(50)  NOT NULL,
  email          VARCHAR(255) NOT NULL,
  password_hash  VARCHAR(255) NOT NULL,
  created_at     TIMESTAMP    NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (user_id),
  UNIQUE KEY uq_users_username (username),
  UNIQUE KEY uq_users_email (email)
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS games (
  game_id    BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  title      VARCHAR(255) NOT NULL,
  created_at TIMESTAMP    NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (game_id),
  KEY idx_games_title (title)
) ENGINE=InnoDB;

-- GameReview (5.1): rating, review comment, timestamp. Owned by Gamer and Game.
CREATE TABLE IF NOT EXISTS game_reviews (
  review_id   BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  user_id     BIGINT UNSIGNED NOT NULL,
  game_id     BIGINT UNSIGNED NOT NULL,
  rating      TINYINT UNSIGNED NOT NULL,
  review_text TEXT NULL,
  created_at  TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (review_id),
  CONSTRAINT fk_reviews_user FOREIGN KEY (user_id) REFERENCES users (user_id) ON DELETE CASCADE,
  CONSTRAINT fk_reviews_game FOREIGN KEY (game_id) REFERENCES games (game_id) ON DELETE CASCADE,
  CONSTRAINT ck_reviews_rating CHECK (rating BETWEEN 1 AND 10)
) ENGINE=InnoDB;

-- List (5.1): user-created game list.
CREATE TABLE IF NOT EXISTS lists (
  list_id    BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  user_id    BIGINT UNSIGNED NOT NULL,
  list_title VARCHAR(200) NOT NULL,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (list_id),
  CONSTRAINT fk_lists_user FOREIGN KEY (user_id) REFERENCES users (user_id) ON DELETE CASCADE
) ENGINE=InnoDB;

-- Comments on reviews (UC-14) and on lists (UC-15): exactly one parent.
CREATE TABLE IF NOT EXISTS comments (
  comment_id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  user_id    BIGINT UNSIGNED NOT NULL,
  review_id  BIGINT UNSIGNED NULL,
  list_id    BIGINT UNSIGNED NULL,
  body       TEXT NOT NULL,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (comment_id),
  CONSTRAINT fk_comments_user   FOREIGN KEY (user_id)   REFERENCES users (user_id)        ON DELETE CASCADE,
  CONSTRAINT fk_comments_review FOREIGN KEY (review_id) REFERENCES game_reviews (review_id) ON DELETE CASCADE,
  CONSTRAINT fk_comments_list   FOREIGN KEY (list_id)   REFERENCES lists (list_id)        ON DELETE CASCADE,
  CONSTRAINT ck_comments_one_parent
    CHECK ((review_id IS NOT NULL) + (list_id IS NOT NULL) = 1)
) ENGINE=InnoDB;
