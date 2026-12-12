# Game search and community reviews for Team 03

The API uses the MySQL database defined by [the team's schema](mysql_game_review_aggregator.sql). Starting the server never creates a database, changes the schema, or imports sample data. The review feature uses the existing tables and requires no migration.

## Run locally with the team's MySQL instance

Requirements: Node.js 24, npm, and network access to MySQL 8.0.16+ with the team's schema already installed. Ask the teammate managing the database for the host, database name, and an application login. A read-only login can serve search and public reviews. To enable review submissions and review interactions, grant the application login SELECT on the schema, INSERT on Reviews, UserGameStatus, Likes, Comments, and Reports, UPDATE on UserGameStatus, Reviews, and Reports, and DELETE on Comments. The schema script begins with DROP DATABASE, so run it only when creating a disposable database.

From the repo root in PowerShell:

```powershell
cd code/database
npm.cmd install
Copy-Item .env.example .env
```

Set DATABASE_URL in .env, for example `mysql://game_reader:YOUR_PASSWORD@127.0.0.1:3306/game_review_aggregator`. Percent-encode reserved characters in the username and password. For a remote server requiring TLS, set MYSQL_TLS=true and configure the server CA through NODE_EXTRA_CA_CERTS if needed. Keep .env private.

```powershell
npm.cmd start
```

Open http://localhost:3000. Type part of a title. Genre, platform, and minimum community score can be combined. Clearing all fields browses the catalog. Results rank exact and prefix matches first and paginate at 24 games.

## Use community reviews

Select a game title in search to open the game page. Anyone can read the published reviews and switch from most liked to newest first. Sign in with a provisioned Users account, save the game's playthrough status as Playing or Played, then post a written review with a rating from 0 to 10. Each account can post one review per game. Published reviews contribute to the community score on the game page and in search.

Signed-in users can like and comment on reviews and flag a review or its comments. Each user can report a given review once. On the game page, moderators and admins can dismiss reports or remove flagged content. Reviews flagged by more distinct users appear first in the queue. Removing a review unpublishes it and excludes it from the game score.

Use a Users row with a password hash created by `hashPassword` in [review-auth.mjs](review-auth.mjs). To generate one from PowerShell in `code/database`, enter the password when prompted and store the printed hash in the account's `password_hash` field using your database client.

```powershell
$OutputEncoding = [System.Text.UTF8Encoding]::new($false)
Read-Host -MaskInput 'Review password' | node --input-type=module -e "import {readFileSync} from 'node:fs'; import {hashPassword} from './review-auth.mjs'; console.log(await hashPassword(readFileSync(0, 'utf8').replace(/\r?\n$/, '')))"
```

`Read-Host -MaskInput` requires PowerShell 7. Review sessions expire after eight hours or when the server restarts. Open the app on `http://localhost:3000` for local testing or use HTTPS on a deployed host.

## What the results mean

| UI field | MySQL source |
|---|---|
| Title, description, image | Games |
| Genre | GameGenres joined to Genres |
| Platform | GamePlatforms joined to Platforms |
| Community score and review count | GameAggregateRatings, using the team's published community review calculation |

Unrated games appear under Any score. With a minimum score selected, only rated games qualify. The SQL schema seeds genre and platform options, but no game rows or genre/platform assignments. When Games is empty the UI correctly shows zero results. Steam and itch.io are catalog sources; the Platforms table contains entries such as PC and Xbox.

**Team sample data.** For a fresh test database, use the existing Game_Review_Aggregator_Test_Script.sql after initializing the team schema. With those fixtures, searching Stardew with Simulation, PC and a minimum score of 8 returns Stardew Valley (8.5 from two published reviews). The sample script uses explicit IDs and is intended for clean test databases only.

## Integrate or deploy

Install the app with `mysql_game_review_aggregator.sql` when creating a disposable database. [The moderation prototype](../../02_moderation_schema.sql) and [its stubs](../../01_core_stubs.sql) use a separate table design. Keep [the prototype demo](../../03_demo_and_tests.sql) on an isolated MySQL instance because it truncates tables such as Users and Games in the same named database.

Use GET /api/games/search?q=bodycam or combine q, genre (ID), platform (ID), minRating (0–10), and page (starting at 1). The response contains games, page and hasMore. GET /api/search/filters returns the IDs and names for both selectors. The team can use these endpoints from another frontend.

For GitHub Pages, copy the contents of public/ into docs/search/, then edit that copy of config.js to set window.GAME_SEARCH_API to the HTTPS origin of the running Node service. Set PAGES_ORIGIN on the API host to https://agentrachel.github.io. Publish main /docs and open /game-review-aggregator/search/. Keep database credentials exclusively on the API host. Local development serves both components together.

Game links from a hosted search open the game page on the Node service so sign-in and review submissions use the same origin.

## Verify

`npm.cmd test` runs the request-validation and query-building tests. For the database integration test, point TEST_DATABASE_URL at a **test** MySQL instance with the repository schema installed and run `npm.cmd run test:mysql`. It adds temporary fixture rows inside a transaction, queries the real Games tables and GameAggregateRatings view, and rolls back. MySQL can still advance auto-increment counters. The test expects the team's original case-insensitive collation. The server startup also checks that the view, genre, and platform queries are accessible.
