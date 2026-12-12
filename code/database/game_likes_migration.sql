-- UC-03 Like a Game. Apply to an existing MySQL application database.
-- Select the application database before running this script.
CREATE TABLE IF NOT EXISTS GameLikes (
    user_id    INT UNSIGNED NOT NULL,
    game_id    INT UNSIGNED NOT NULL,
    created_at TIMESTAMP    NOT NULL DEFAULT CURRENT_TIMESTAMP,
    PRIMARY KEY (user_id, game_id),
    KEY idx_gamelikes_game (game_id),
    CONSTRAINT fk_gamelikes_user FOREIGN KEY (user_id) REFERENCES Users (user_id) ON DELETE CASCADE,
    CONSTRAINT fk_gamelikes_game FOREIGN KEY (game_id) REFERENCES Games (game_id) ON DELETE CASCADE
) ENGINE=InnoDB;
