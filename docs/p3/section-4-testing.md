# 4 Testing and quality evidence

The December 11, 2026 run used the current implementation in `code/database` on Windows, Node.js 24.22.3, Chrome, and a disposable MySQL 8.0.46 database. The requirement and use-case references below are to the P2 baseline. The aggregate-rating definition in §1.3 also appears in P1.

## 4.1 What we chose to test, and why

| What could go wrong | How bad would it be | What we did about it |
|---|---|---|
| A guest publishes a review, a player reviews a game they have never played, or submitted reviews disappear after reload. | High. The app could publish invalid content or lose a user's work. | Exercised the sign-in and playthrough conditions through HTTP, then submitted reviews from 20 accounts and checked each review's exact text after a Chrome reload. |
| Users see the wrong search results, review order, or aggregate score. | High. The app could mislead a user comparing games. | Checked expected titles and filters with seeded data, forced popularity and recency to disagree, and calculated the mixed-source review score independently. |
| Guests or ordinary users reach moderator actions, or reports affect the wrong list or review. | High. A user could act on someone else's content or expose staff-only information. | Tried staff routes from guest and ordinary accounts, attempted cross-list actions, and checked the state after moderator decisions. |
| Search slows down under concurrent use or key controls overlap on a narrow screen. | Medium to high. Users may be unable to find a game or complete a task. | Ran 100 searches with 20 concurrent clients and checked the main Chrome views at 360 and 1366 px. |

## 4.2 Partitions and boundaries

| Input or condition | Classes the specification distinguishes | Boundary values and representative cases | Test ID or NONE |
|---|---|---|---|
| Review author and playthrough status | Guest or signed in. No log, Not Played, Playing, or Played. | Guest is denied. No log and Not Played are rejected. Playing and Played are eligible. | T02 |
| Community review rating and text | Score in or out of the supported range. Review text present or blank. | Scores −0.1, 0, 10, and 10.1. Whitespace-only text. | T02 |
| External rating input | Valid score, missing score, or score outside the stored 0–100 scale. | 0, 70, 90, null, and 101. | T07. Exact 100 and a negative external score are NONE. |
| Review order | Empty list, most liked, or newest first. | An older review has one like. A newer review has zero likes. | T03. A tie in both likes and publication time is NONE. |
| Search criteria and load | Matches or misses. Title with literal wildcard characters. Genre, platform, and minimum score filters. | Literal `%` and `_`, equality at the minimum score, and a minimum just above the score. Twenty concurrent clients issue 100 searches. | T01, T06, T07. Sustained load beyond the 100 searches is NONE. |
| Moderator identity and report target | Guest, ordinary user, or staff. Report belongs to the selected content or a different list. | Guest and ordinary user attempt staff routes. Staff try a report ID against the wrong list before acting on the correct list. | T08, T09 |
| List creation and membership | Existing or missing first game. Owner or another user. New or duplicate game membership. | Missing first game leaves no list. A duplicate game is rejected. | T10 |
| Browser viewport and persisted reviews | Narrow or desktop layout. Fresh page or page reload. | Widths 360 and 1366 px. Exactly 20 distinct reviews after reload. | T04, T05. Other browsers, pinch zoom, and enlarged system text are NONE. |

## 4.3 Test inventory and oracle sources

The oracle is the expected result set before the test runs. For rows that cover an existing suite, the source file contains the specific assertions.

| ID | What it exercises | Oracle | Source of the oracle | Result |
|---|---|---|---|---|
| T01 | [Concurrent search](../../code/database/test/quality.mysql.test.mjs) | Twenty clients make 100 searches. Each returns its fixture title and at least 95 finish within 3 seconds. | QR-01, QAS-01, and UC-05 | Pass |
| T02 | [Review submission boundaries](../../code/database/test/quality.mysql.test.mjs) | A guest, an account without a playthrough log, and a player marked Not Played cannot publish. Playing and Played accept a written review at 0 and 10. Scores outside 0–10 and blank text are rejected. | FR-04 and FR-05, UC-02 main and alternate flows, and the schema's rating range | Pass |
| T03 | [Review ordering](../../code/database/test/quality.mysql.test.mjs) | A new game has no reviews. Of two fixture reviews, the older one with one like comes first by default, and the newer one comes first when sorted by recency. | FR-07 and UC-06 main flow and alternate flows | Pass |
| T04 | [Review persistence in Chrome](../../code/database/test/quality.browser.test.mjs) | The reloaded game page contains exactly the 20 distinct review texts submitted through the API. | FR-03 and QR-04 | Pass |
| T05 | [Responsive layout in Chrome](../../code/database/test/quality.browser.test.mjs) | Main views load without horizontal document overflow. Visible form controls fit the viewport and do not overlap at 360 or 1366 px. | QR-02 and QAS-02 | Pass at both widths |
| T06 | [MySQL search and filtering](../../code/database/test/mysql.test.mjs) | A title containing literal wildcards matches the intended record, keeps a single result when multiple tags are assigned, and appears only when the selected filters match. | FR-01, FR-10, and UC-05 | Pass |
| T07 | [Multi-source display and score](../../code/database/test/social.mysql.test.mjs) | The game page returns the external review's source and link. Scores 8.5, 90/100, and 70/100 yield 8.17/10. Removing the community review leaves 8.00, from two valid external scores. | FR-02, FR-06, FR-08, and the §1.3 aggregate rating definition. The fixture applies the documented equal-weight and 0–100 normalization rule. | Pass |
| T08 | [Moderator authorization](../../code/database/test/accounts.mysql.test.mjs) | Guest and ordinary-user requests to staff endpoints are denied. A suspended user loses their existing session and cannot sign in while suspended. | QR-03, QAS-03, ADR-03, and UC-20 | Pass |
| T09 | [Reporting and moderation](../../code/database/test/social.mysql.test.mjs) | Reports on lists, reviews, and comments appear to staff. A report from another list cannot be acted on using the selected list's path. A moderator can remove flagged content from public view. | FR-08 and FR-09, UC-16 through UC-19, and ADR-03 | Pass |
| T10 | [List creation and ownership](../../code/database/test/social.mysql.test.mjs) | Creating a list saves its first game. Creation rolls back if that game is missing, and only the owner can add another game. | UC-10 includes UC-11, and §5.1 assigns one owner per list | Pass |

## 4.4 Results

| Measure | Evidence |
|---|---|
| Tests run / passing / failing | 27 leaf cases run / 27 passing / 0 failing. Node reports 29 results because it also counts the account and browser parent suites. The separate coverage command reruns a subset. |
| Search load | T01 returned 100/100 expected results within 3 seconds. On local MySQL with 1,000 added catalog rows, p95 was 82.7 ms and the longest search was 103.3 ms. |
| Browser results | Chrome rendered all 20 exact review texts after reload. The responsive checks passed at 360 and 1366 px across search, game details, list browsing and details, registration, sign-in, profile, and administration. |
| Flakiness and run conditions | No final-run flaky failure was observed. T01 measures wall-clock time, which depends on machine and database load. T05 uses an installed Chrome browser and runs against the local app and disposable database. |
| Defects found | The first layout test counted controls inside collapsed disclosure panels as overlapping, even though they were hidden. The test now checks visible controls and also opens a review report form before checking it. The corrected run found no new product defect. Existing regression tests cover the previously identified stale-password session race. |

From `code/database`, install npm dependencies, start a disposable MySQL instance initialized with `mysql_game_review_aggregator.sql`, and set `TEST_DATABASE_URL` to that database. The browser checks require installed Chrome or a Chromium executable specified by `CHROMIUM_PATH`.

```powershell
npm.cmd test
npm.cmd run test:mysql
npm.cmd run test:browser
npm.cmd run test:coverage
```

## 4.5 Two numbers, not one

| Measure | Value | What it tells the reader |
|---|---|---|
| Line coverage | 97.24% | Node's V8 coverage for the explicitly measured search and account modules, `search.mjs`, `account-auth.mjs`, and `accounts.mjs`. |
| Branch coverage | 87.30% | The same three modules, aggregated. Browser JavaScript, SQL statements, and the full application server process fall outside this coverage run. |
| Assertion strength | 0 of 27 leaf cases lack assertions. 0 assert only that nothing threw. In two targeted mutation checks, the new tests rejected both deliberately broken variants. | T02 detected the removed playthrough gate. T03 detected a default sort switched to recency. The two changes were tested in a temporary checkout. This is a targeted check with no suite-wide mutation score. |

The measured search and account paths were broadly exercised, and two seeded behavior changes were detected, while the coverage percentages describe only those three modules.

## 4.6 What this suite cannot catch

The search benchmark uses local HTTP and MySQL, so it cannot show how a remote database, shared hosting, or sustained traffic would affect response times. The browser tests cover two exact widths in Chrome with fixture content and check geometry for visible controls. They could miss very long localized text, keyboard traps, screen-reader issues, or rendering differences in Safari and Firefox. The persistence check reloads the page while the app is running, so it leaves backup restoration and recovery after a database outage untested. Seeded external reviews exercise display and scoring with known inputs, while vendor collection and permission to reuse live data remain outside the test scope.

## 4.7 Known defects and limitations

| ID | What is wrong or limited | Effect on the user | Why it is still here |
|---|---|---|---|
| L-01 | The delivered server reads external reviews already stored in MySQL. There is no live review sync. | New vendor reviews appear only after the stored data is updated. | The tested demo uses seeded reviews and a separate catalog import. A live vendor adapter remains outside the delivered runtime. |
| L-02 | Public reuse permissions for the bundled vendor catalog remain unresolved under CON-01. | The public demo should use the included SQL fixtures until catalog sources are cleared. | Rolimon's publishes a public-reuse restriction. Steam Store data and the external thumbnails have not been cleared for redistribution. |
| L-03 | Performance evidence is local. | The observed latency does not predict performance on a hosted or larger catalog. | The available acceptance run used a disposable local database and 1,000 added fixture rows. |
| L-04 | The responsive suite covers Chrome with fixed widths and fixture content. | Rendering defects in other browsers or with enlarged text may go undetected. | Extra browser engines and accessibility settings are outside this run. |
