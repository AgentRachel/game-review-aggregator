-- FR-06 aggregate rating. Select the application database before running.
-- Community ratings are out of 10 and external ratings are stored out of 100.
-- Run as the database owner. Existing rating rows are preserved.
CREATE OR REPLACE VIEW GameAggregateRatings AS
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
