# Game search and community reviews for Team 03

The API uses the MySQL database defined by [the team's schema](mysql_game_review_aggregator.sql). Starting the server never creates a database, changes the schema, or imports sample data. Accounts need the `UserSessions` and `AccountEvents` tables and the account columns on `Users`: they are in the current schema, and a database created from an older copy gets them from [account_management_migration.sql](account_management_migration.sql) (run it once). The server refuses to start, with that instruction, if they are missing.

## Run locally with the team's MySQL instance

Requirements: Node.js 24, npm, and network access to MySQL 8.0.16+ with the team's schema already installed. Ask the teammate managing the database for the host, database name, and an application login. A read-only login can serve search and public reviews. Because sign-in sessions are stored in the database, the application login needs SELECT on the schema plus INSERT, UPDATE, and DELETE on Users, UserSessions, and AccountEvents. To enable review submissions and review interactions, also grant INSERT on Reviews, UserGameStatus, Likes, Comments, and Reports, UPDATE on UserGameStatus, Reviews, and Reports, and DELETE on Comments. Deleting an account removes that user's content through the schema's cascades, so the login needs DELETE on Users only, not on the content tables. The schema script begins with DROP DATABASE, so run it only when creating a disposable database.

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

Select a game title in search to open the game page. Anyone can read the published reviews and switch from most liked to newest first. Sign in (or create an account, see below), save the game's playthrough status as Playing or Played, then post a written review with a rating from 0 to 10. Each account can post one review per game. Published reviews contribute to the community score on the game page and in search.

Signed-in users can like and comment on reviews and flag a review or its comments. Each user can report a given review once. On the game page, moderators and admins can dismiss reports or remove flagged content. Reviews flagged by more distinct users appear first in the queue. Removing a review unpublishes it and excludes it from the game score.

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
| Community score and review count | GameAggregateRatings, using the team's published community review calculation |

Unrated games appear under Any score. With a minimum score selected, only rated games qualify. The SQL schema seeds genre and platform options, but no game rows or genre/platform assignments. When Games is empty the UI correctly shows zero results. Steam and itch.io are catalog sources; the Platforms table contains entries such as PC and Xbox.

**Team sample data.** For a fresh test database, use the existing Game_Review_Aggregator_Test_Script.sql after initializing the team schema. With those fixtures, searching Stardew with Simulation, PC and a minimum score of 8 returns Stardew Valley (8.5 from two published reviews). The sample script uses explicit IDs and is intended for clean test databases only.

## Integrate or deploy

Install the app with `mysql_game_review_aggregator.sql` when creating a disposable database. [The moderation prototype](../../02_moderation_schema.sql) and [its stubs](../../01_core_stubs.sql) use a separate table design. Keep [the prototype demo](../../03_demo_and_tests.sql) on an isolated MySQL instance because it truncates tables such as Users and Games in the same named database.

Use GET /api/games/search?q=bodycam or combine q, genre (ID), platform (ID), minRating (0–10), and page (starting at 1). The response contains games, page and hasMore. GET /api/search/filters returns the IDs and names for both selectors. The team can use these endpoints from another frontend.

For GitHub Pages, copy the contents of public/ into docs/search/, then edit that copy of config.js to set window.GAME_SEARCH_API to the HTTPS origin of the running Node service. Set PAGES_ORIGIN on the API host to https://agentrachel.github.io. Publish main /docs and open /game-review-aggregator/search/. Keep database credentials exclusively on the API host. Local development serves both components together.

Game links from a hosted search open the game page on the Node service so sign-in and review submissions use the same origin.

## Verify

`npm.cmd test` runs the request-validation and query-building tests and the account rule tests (usernames, emails, passwords, hashing, throttling). For the database integration test, point TEST_DATABASE_URL at a **test** MySQL instance with the repository schema installed and run `npm.cmd run test:mysql`. It adds temporary fixture rows inside a transaction, queries the real Games tables and GameAggregateRatings view, and rolls back. MySQL can still advance auto-increment counters. The test expects the team's original case-insensitive collation. `test:mysql` also runs the account integration test. It drives registration, sign-in, throttling, QR-03 unauthorized-access attempts by anonymous and ordinary accounts, suspension, role changes, password and email changes, and deletion over HTTP against the real database. It deletes every account it created. The server startup also checks that the view, genre, and platform queries are accessible.
