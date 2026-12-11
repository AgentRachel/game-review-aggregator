-- =====================================================================
-- Game Review Aggregator: Sample Data + Consolidated Query Test Script
-- MySQL 8.0.16+
--
-- RUN ORDER:
--   1. Open a CLEAN test database.
--   2. Run the project's schema SQL first. It creates:
--        game_review_aggregator
--      and its tables, seed genres/platforms/source, view, and triggers.
--   3. Run this entire script in the MySQL client / Workbench.
--
-- IMPORTANT:
--   This script inserts explicit IDs (1-3) and is intended for a CLEAN
--   database created from the supplied project schema. Do not run it
--   against a database containing real/project data.
--
--   The SELECT statements print the actual query results. Compare them
--   with the oracle values in the accompanying unit test document.
-- =====================================================================

USE game_review_aggregator;

-- ---------------------------------------------------------------------
-- 1. SAMPLE DATA
--    The schema already seeds:
--      Genres:    1 RPG, 2 Adventure, 3 Simulation, 4 Strategy,
--                 5 Action, 6 Shooter, 7 Puzzle, 8 Sports
--      Platforms: 1 PC, 2 PlayStation 5, 3 Xbox, 4 Nintendo Switch
--      Sources:   1 Steam
-- ---------------------------------------------------------------------

INSERT INTO Users
    (user_id, username, email, password_hash, `role`)
VALUES
    (1, 'alice', 'alice@example.test', 'test_hash_alice', 'user'),
    (2, 'bob', 'bob@example.test', 'test_hash_bob', 'user'),
    (3, 'moderator_mia', 'mia@example.test', 'test_hash_mia', 'moderator');

INSERT INTO Games
    (game_id, title, description, release_date, developer, publisher, external_id)
VALUES
    (1, 'Stardew Valley', 'A farming and life simulation game.',
        '2016-02-26', 'ConcernedApe', 'ConcernedApe', 'sample-game-001'),
    (2, 'Hollow Knight', 'A 2D action-adventure game.',
        '2017-02-24', 'Team Cherry', 'Team Cherry', 'sample-game-002'),
    (3, 'Celeste', 'A platforming game about climbing a mountain.',
        '2018-01-25', 'Maddy Makes Games', 'Maddy Makes Games', 'sample-game-003');

INSERT INTO GameGenres (game_id, genre_id)
VALUES
    (1, 2), (1, 3),  -- Stardew Valley: Adventure, Simulation
    (2, 1), (2, 5),  -- Hollow Knight: RPG, Action
    (3, 7), (3, 5);  -- Celeste: Puzzle, Action

INSERT INTO GamePlatforms (game_id, platform_id)
VALUES
    (1, 1), (1, 4),  -- Stardew Valley: PC, Nintendo Switch
    (2, 1),          -- Hollow Knight: PC
    (3, 1), (3, 4);  -- Celeste: PC, Nintendo Switch

INSERT INTO Reviews
    (review_id, user_id, game_id, rating, review_text, is_published)
VALUES
    (1, 1, 1, 9.0, 'Relaxing and full of things to do.', TRUE),
    (2, 2, 1, 8.0, 'A very enjoyable game.', TRUE),
    (3, 1, 2, 10.0, 'Excellent exploration and design.', FALSE),
    (4, 2, 2, 10.0, 'A memorable adventure.', TRUE);

INSERT INTO ExternalReviews
    (external_review_id, game_id, source_id, external_id, rating, review_text)
VALUES
    (1, 1, 1, 'steam-sample-001', 90.00, 'External sample rating.'),
    (2, 1, 1, 'steam-sample-002', 80.00, 'External sample rating.'),
    (3, 2, 1, 'steam-sample-003', 85.00, 'External sample rating.');

INSERT INTO Lists
    (list_id, user_id, list_name, description, is_public)
VALUES
    (1, 1, 'Favorites', 'Alice favorite games.', TRUE),
    (2, 2, 'To Play', 'Games Bob wants to play.', TRUE);

INSERT INTO ListGames (list_id, game_id)
VALUES
    (1, 1), (1, 2),
    (2, 2), (2, 3);

INSERT INTO Likes (like_id, user_id, review_id, list_id)
VALUES
    (1, 2, 1, NULL),
    (2, 1, NULL, 2),
    (3, 3, 4, NULL);

INSERT INTO Comments
    (comment_id, user_id, review_id, list_id, comment_text)
VALUES
    (1, 3, 1, NULL, 'Thanks for sharing this review.'),
    (2, 1, NULL, 2, 'I want to try these games.');

INSERT INTO Reports
    (report_id, reporter_id, review_id, comment_id, list_id, reason, status)
VALUES
    (1, 2, 3, NULL, NULL, 'Please review this unpublished entry.', 'pending'),
    (2, 1, NULL, 1, NULL, 'Sample report already reviewed.', 'reviewed');

INSERT INTO UserGameStatus (status_id, user_id, game_id, status)
VALUES
    (1, 1, 1, 'Played'),
    (2, 1, 2, 'Playing'),
    (3, 2, 3, 'Not Played');

-- ---------------------------------------------------------------------
-- 2. CONSOLIDATED POSITIVE QUERY TESTS
--    Run the script and read the result sets in this order: Q01-Q10.
-- ---------------------------------------------------------------------

-- Q01: List all games alphabetically.
SELECT game_id, title
FROM Games
ORDER BY title;

-- Q02: Get the genres assigned to Stardew Valley (game_id = 1).
SELECT g.genre_name
FROM Genres AS g
JOIN GameGenres AS gg ON gg.genre_id = g.genre_id
WHERE gg.game_id = 1
ORDER BY g.genre_name;

-- Q03: Get the platforms assigned to Stardew Valley (game_id = 1).
SELECT p.platform_name
FROM Platforms AS p
JOIN GamePlatforms AS gp ON gp.platform_id = p.platform_id
WHERE gp.game_id = 1
ORDER BY p.platform_name;

-- Q04: Get published user reviews for Stardew Valley.
--      The unpublished review is intentionally excluded.
SELECT review_id, user_id, rating, is_published
FROM Reviews
WHERE game_id = 1 AND is_published = TRUE
ORDER BY review_id;

-- Q05: Read the project's aggregate ratings view.
SELECT game_id, title, user_review_count, avg_user_rating,
       external_review_count, avg_external_rating
FROM GameAggregateRatings
ORDER BY game_id;

-- Q06: Get games in Alice's Favorites list (list_id = 1).
SELECT g.game_id, g.title
FROM ListGames AS lg
JOIN Games AS g ON g.game_id = lg.game_id
WHERE lg.list_id = 1
ORDER BY g.title;

-- Q07: Count all user reviews per game, including unpublished reviews.
SELECT g.game_id, g.title, COUNT(r.review_id) AS total_user_reviews
FROM Games AS g
LEFT JOIN Reviews AS r ON r.game_id = g.game_id
GROUP BY g.game_id, g.title
ORDER BY g.title;

-- Q08: Get Alice's game status records.
SELECT u.username, g.title, ugs.status
FROM UserGameStatus AS ugs
JOIN Users AS u ON u.user_id = ugs.user_id
JOIN Games AS g ON g.game_id = ugs.game_id
WHERE u.user_id = 1
ORDER BY g.title;

-- Q09: Get pending reports.
SELECT report_id, reporter_id, review_id, comment_id, list_id, status
FROM Reports
WHERE status = 'pending'
ORDER BY report_id;

-- Q10: Count likes on each review.
SELECT r.review_id, COUNT(l.like_id) AS like_count
FROM Reviews AS r
LEFT JOIN Likes AS l ON l.review_id = r.review_id
GROUP BY r.review_id
ORDER BY r.review_id;

-- ---------------------------------------------------------------------
-- 3. NEGATIVE / CONSTRAINT TESTS
--
-- These are deliberately commented out so the main script completes
-- and all Q01-Q10 result sets are displayed.
--
-- To test one negative case:
--   a. Remove the leading "--" from ONLY that INSERT statement.
--   b. Run it separately.
--   c. Confirm MySQL rejects it for the expected constraint/trigger.
--   d. Do not leave the invalid row in the database.
--
-- N01: Duplicate username (unique key should reject).
-- INSERT INTO Users (username, email, password_hash, `role`)
-- VALUES ('alice', 'another@example.test', 'test_hash', 'user');
--
-- N02: Duplicate review by same user for same game (unique key should reject).
-- INSERT INTO Reviews (user_id, game_id, rating, review_text, is_published)
-- VALUES (1, 1, 7.0, 'Duplicate review test.', TRUE);
--
-- N03: Rating above 10 (CHECK constraint should reject).
-- INSERT INTO Reviews (user_id, game_id, rating, review_text, is_published)
-- VALUES (3, 3, 11.0, 'Invalid rating test.', TRUE);
--
-- N04: Review references a nonexistent game (foreign key should reject).
-- INSERT INTO Reviews (user_id, game_id, rating, review_text, is_published)
-- VALUES (3, 999, 7.0, 'Invalid game reference test.', TRUE);
--
-- N05: Like references neither a review nor a list (trigger should reject).
-- INSERT INTO Likes (user_id, review_id, list_id)
-- VALUES (1, NULL, NULL);
--
-- N06: Like references both a review and a list (trigger should reject).
-- INSERT INTO Likes (user_id, review_id, list_id)
-- VALUES (1, 1, 1);

-- End of consolidated test script.
