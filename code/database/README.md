# Game search and community reviews for Team 03

The API uses the MySQL database defined by [the team's schema](mysql_game_review_aggregator.sql). Starting the server never creates a database, changes the schema, or imports sample data. Accounts need the `UserSessions` and `AccountEvents` tables and the account columns on `Users`: they are in the current schema, and a database created from an older copy gets them from [account_management_migration.sql](account_management_migration.sql) (run it once). The server refuses to start, with that instruction, if they are missing.

## Run locally with the team's MySQL instance

Requirements: Node.js 24, npm, and network access to MySQL 8.0.16+ with the team's schema already installed. Ask the teammate managing the database for the host, database name, and an application login. A read-only login can serve search and public reviews. For account management, grant SELECT on the schema, INSERT, UPDATE, and DELETE on Users, INSERT and DELETE on UserSessions, and INSERT on AccountEvents. To enable review submissions and review interactions, also grant INSERT on Reviews, UserGameStatus, Likes, Comments, and Reports, UPDATE on UserGameStatus, Reviews, and Reports, and DELETE on Comments. Deleting a user cascades to their content. The schema script begins with DROP DATABASE, so run it only when creating a disposable database.

Game lists use the existing schema. Grant INSERT on Lists and ListGames and UPDATE on Lists for list ownership checks and moderation.

Game likes require INSERT on GameLikes. For an existing MySQL database, select the application database and run [game_likes_migration.sql](game_likes_migration.sql). Fresh installations already include the table.

For an existing MySQL database, run [aggregate_ratings_migration.sql](aggregate_ratings_migration.sql) as the database owner to update the rating view. The migration preserves existing reviews. Fresh installations already include the updated view.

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

Open http://localhost:3000. Type part of a title. Genre, platform, and minimum aggregate rating can be combined. Clearing all fields browses the catalog. Results rank exact and prefix matches first and paginate at 24 games.

## Load or count the vendor catalog

Run these commands from `code/database` with `DATABASE_URL` configured. Counting uses SELECT on Games. Importing also needs INSERT on Games.

```powershell
npm.cmd run catalog -- counts
npm.cmd run catalog -- import
```

The bundled [catalog](vendor_catalog.json) fills the database to 50 Steam games, 200 Roblox experiences, and 100 itch.io games. The bundle contains titles and vendor identifiers. Existing rows stay in place, including rows from vendors already above the target. Vendor totals use the `steam:`, `roblox:`, and `itch:` prefixes. Older rows without an identified vendor count as `unclassified`. The same title available from different vendors remains a separate listing for each vendor. The bundled Roblox entries use universe IDs, marked with `roblox:universe-`.

The catalog includes source credits and license details. Steam IDs and titles come from The Game Census under CC BY 4.0. Roblox IDs and titles come from Ivan Kuria’s MIT-licensed bloxscout-data registry. itch.io titles and listing identifiers come from its top-rated browse RSS feeds. [The Game Census](https://thegamecensus.com/data) · [bloxscout-data](https://github.com/IvanKuria/bloxscout-data) · [itch.io browse feeds](https://itch.io/updates/rss-feeds-for-browsing-games)

## Use community reviews

Select a game title in search to open the game page. Anyone can read published community reviews and switch from most liked to newest first. The separate External reviews section shows stored review text, its source, and any available score, date, or original link. Sign in (or create an account, see below), save the game's playthrough status as Playing or Played, then post a written review with a rating from 0 to 10. Each account can post one review per game.

Signed-in users can like a game once from its game page. Game likes have their own count.

Signed-in users can like and comment on reviews and flag a review or its comments. Each user can report a given review once. On the game page, moderators and admins can dismiss reports or remove flagged content. Reviews flagged by more distinct users appear first in the queue. Removing a review unpublishes it and excludes it from the game score.

## Use game lists

Open **Lists** to browse public lists. To create a list, sign in, search the game catalog, choose the first game, and save the list with a name. The same game picker lets the owner add more games from the list page.

Signed-in users can like, comment on, or report a public list. A user can report any given list, review, or comment once. A report leaves the content visible while it awaits a decision. Moderators can find flagged lists and list comments under **Flagged content** on the Lists page. The list page lets staff dismiss the report, remove the reported comment, or take the list out of public view.

## P2 use cases

| Use cases | Where to use them |
|---|---|
| UC-01 Log Game Playthrough Status, UC-02 Create a Review, UC-04 Rate a Game | On a game page, save a playthrough status, then submit a review with a rating. |
| UC-03 Like a Game | Sign in and select **Like game** on the game page. |
| UC-05 Search for Games, UC-06 View Game Reviews, UC-07 View Game Details | Search or filter the catalog, then open a game page for details, aggregate rating, and published reviews. |
| UC-08 Register/Login | Use **Sign in / Register**. |
| UC-10 Create a List, UC-11 Add Game to List | Open **Lists**, choose a game to create a list, then add more games from its page. |
| UC-12 Like a List, UC-13 Like a Review, UC-14 Comment on Review, UC-15 Comment on List | Use the signed-in controls below the review or on the list page. |
| UC-16 Report a List, UC-17 Report a Review, UC-18 Report a Comment | Open the report form next to the relevant content and submit a reason. |
| UC-19 Review Flagged Content | From **Accounts**, open a game or list in **Flagged content** to review its reports and make a decision. |
| UC-20 Ban Account | Staff can suspend an account from **Accounts**. Suspension revokes its sessions and blocks future sign-ins until staff reactivate it. |

## Accounts (internal account management subsystem)

This implements UC-08 Register/Login and the Account / Authorization Service from P2 §6.3. Permission checks run on the server (ADR-03, QR-03). UC-09 Link External Account is not built because vendor sign-in is outside the system boundary (P1 §1.2 and §2.1).

| Page or command | What it does |
|---|---|
| `/account.html` → Create account | Register with a username (3–30 letters, numbers, `_ . -`, staff-like names reserved), an email address, and a password of at least 8 characters that is not common and does not contain the username or email. The new account is signed in straight away. |
| `/account.html` → Sign in | Sign in with your username or email. Five wrong passwords for one login within 15 minutes, or 30 from one address, are refused for the rest of that window. A suspended account is told why. |
| `/account.html` when signed in | Profile and activity counts, change email or password (both need the current password; changing the password signs out your other sessions), list and sign out individual sessions, recent account activity, and delete the account (needs the password plus your username typed in; the last active admin cannot delete themselves). |
| `/admin.html` (moderators and admins) | Find accounts by username, plus email for admins, filtered by role and status. Moderators can suspend or reactivate regular users. Admins can also change roles and suspend moderators. Nobody can change their own role or status, and admins must be demoted before they can be suspended. Suspending requires a reason and signs the account out at once. Each account has a history of these changes. |
| `npm.cmd run accounts -- set-role <username> admin` | Makes the first admin, run by whoever manages the database. `reactivate <username>` and `list` are also available. |

Sessions last eight hours, survive server restarts, and are stored as SHA-256 hashes of the browser cookie. A role change or suspension takes effect on the account's next request. The sign-in throttle is kept in memory, so it resets when the server restarts. Password reset by email is not included because the project has no email service. A user who forgets their password needs an admin, through the database host. Existing accounts with hashes made by `hashPassword` still sign in. To set a password by hand, run this from PowerShell in `code/database`, enter the password when prompted, and store the printed hash in the account's `password_hash` field using your database client:

```powershell
$OutputEncoding = [System.Text.UTF8Encoding]::new($false)
Read-Host -MaskInput 'Password' | node --input-type=module -e "import {readFileSync} from 'node:fs'; import {hashPassword} from './account-auth.mjs'; console.log(await hashPassword(readFileSync(0, 'utf8').replace(/\r?\n$/, '')))"
```

`Read-Host -MaskInput` requires PowerShell 7. Open the app on `http://localhost:3000` for local testing or use HTTPS on a deployed host, because the session cookie is marked Secure.

API (JSON, same origin): `POST /api/accounts`, `GET|POST|DELETE /api/session`, `GET|DELETE /api/account`, `PUT /api/account/email`, `PUT /api/account/password`, `DELETE /api/account/sessions[/<id>]`, `GET /api/admin/users`, `GET /api/admin/users/<id>/events`, `PATCH /api/admin/users/<id>` with `{role}` and/or `{status, reason}`. Errors are `{error, field?}`. The old `/api/review-session` path still signs in and out.

## What the results mean

| UI field | MySQL source |
|---|---|
| Title, description, image | Games |
| Genre | GameGenres joined to Genres |
| Platform | GamePlatforms joined to Platforms |
| Aggregate rating and rating count | GameAggregateRatings, averaging published community ratings and stored external ratings |

The aggregate gives each rating equal weight. Community ratings use a 0–10 scale. External ratings use a 0–100 scale and are divided by ten for the aggregate. Missing and out-of-range external scores are omitted. The app reads external reviews from MySQL, so the external section depends on data already loaded into ExternalReviews and ReviewSources.

**Team sample data.** For a fresh test database, use the existing Game_Review_Aggregator_Test_Script.sql after initializing the team schema. With those fixtures, searching Stardew with Simulation, PC and a minimum score of 8 returns Stardew Valley (8.5 from two community ratings and two external ratings). The sample script uses explicit IDs and is intended for clean test databases only.

## Integrate or deploy

Install the app with `mysql_game_review_aggregator.sql` when creating a disposable database. [The moderation prototype](../../02_moderation_schema.sql) and [its stubs](../../01_core_stubs.sql) use a separate table design. Keep [the prototype demo](../../03_demo_and_tests.sql) on an isolated MySQL instance because it truncates tables such as Users and Games in the same named database.

Use GET /api/games/search?q=bodycam or combine q, genre (ID), platform (ID), minRating (0–10 aggregate), and page (starting at 1). The response contains games, page and hasMore. Each game has a combined `rating`, a `ratingCount` for scores included in it, and a `reviews` count for published community reviews. GET /api/search/filters returns the IDs and names for both selectors.

For GitHub Pages, copy the contents of public/ into docs/search/, then edit that copy of config.js to set window.GAME_SEARCH_API to the HTTPS origin of the running Node service. Set PAGES_ORIGIN on the API host to https://agentrachel.github.io. Publish main /docs and open /game-review-aggregator/search/. Keep database credentials exclusively on the API host. Local development serves both components together.

Game links from a hosted search open the game page on the Node service so sign-in and review submissions use the same origin.

## Verify

`npm.cmd test` runs the request-validation and query-building tests and the account rule tests (usernames, emails, passwords, hashing, throttling). For the database integration test, point TEST_DATABASE_URL at a **test** MySQL instance with the repository schema installed and run `npm.cmd run test:mysql`. It adds temporary fixture rows inside a transaction, queries the real Games tables and GameAggregateRatings view, and rolls back. MySQL can still advance auto-increment counters. The test expects the team's original case-insensitive collation. `test:mysql` also runs the account integration test. It drives registration, sign-in, throttling, QR-03 unauthorized-access attempts by anonymous and ordinary accounts, suspension, role changes, password and email changes, and deletion over HTTP against the real database. It deletes every account it created. The server startup also checks that the view, genre, and platform queries are accessible.

The social integration test exercises game likes, list ownership, review and list interactions, report scoping, and moderator access over HTTP. It deletes its test users and games afterward.

The MySQL suite also runs the 100-search benchmark, review submission boundaries, and default review-order acceptance tests. With the same disposable `TEST_DATABASE_URL`, run `npm.cmd run test:browser` for the 20-review reload and viewport tests. It uses installed Chrome by default. Set `CHROMIUM_PATH` to use a specific Chromium executable. Run `npm.cmd run test:coverage` to reproduce the measured search and account coverage. See [P3 Section 4](../../docs/p3/section-4-testing.md) for the test oracles, results, and limits.
