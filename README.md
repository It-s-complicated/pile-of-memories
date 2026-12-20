# Pile of Memories

A private spatial memory board for capturing, clustering, and revisiting ideas.

Core loop:

- capture rough memories and ideas quickly
- place them spatially instead of burying them in lists
- rearrange and cluster items as their meaning changes
- enrich saved Markdown in the background with an editable title, card type and labels
- read Markdown cards and edit their title, text, tags, and derived links in one dialog

Memory cards are Svelte Flow nodes persisted in SQLite on the Node server. TanStack DB keeps a reactive client
collection backed by SQLite in the browser's origin-private file system (OPFS). SvelteKit
`query.live` streams complete, authoritative snapshots after in-process post-commit invalidations.

The guided creation and placement idea is captured in [GUIDED_MEMORY_PLACEMENT.md](GUIDED_MEMORY_PLACEMENT.md).
The database schema is described in [DATABASE_SCHEMA.md](DATABASE_SCHEMA.md).

New cards are classified as **Memory** (a personal recollection), **Idea** (something to try or
create), or **Note** (reference information, reminders, or tasks). TypeSafe selects the type in
the same request as tag suggestions. Edit the finished card to change any of these fields.

**Save** commits the original Markdown to server SQLite before closing capture with “Memory saved”.
If saving fails the draft stays open. There is no review step. A background worker enriches the
memory and places only that card, even if the app is closed. Missing credentials or repeated provider
failures yield an editable Memory with a title from its text; supplied titles and types take priority.
The completed card appears through live sync. Only the originating tab pans to it, preserving zoom.
Choose **Reorganize** manually to preview a new arrangement for the board.

## Export

Open **Board tools** next to the board title and choose **Export memories** to download a versioned JSON file of all
saved memories, including archived ones, Markdown bodies, IDs, canvas positions, timestamps,
Markdown links, and assigned tags/topics. The complete vocabulary includes IDs, types and
enrichment descriptions, even for unused labels. `pendingMemories` contains committed captures
not yet on the board, with their UUID, Markdown, timestamp and any supplied metadata/source IDs.

Version 4 adds `relationshipDecisions`: every confirmed, rejected or manual pair, including
choices hidden by archiving. Generated suggestions, provider judgments, caches, usage counters,
queue state, analytics, credentials, browser preferences and unsaved drafts are not included.

The download reads one server SQLite snapshot and requires the approved session and a working
connection. Save edits and apply layout previews before exporting. This is a data export;
it is not a backup. Only [local development snapshots](#local-development-snapshot) can be seeded from it.

## Development

Use Node 26, pnpm and the repository's Vite+. No database daemon, tunnel or manual
migration step is needed. For a synthetic board use [Mock mode](#mock-mode). For a real local
sign-in, configure the variables in [.env.example](.env.example) in a private `.env`:

```sh
vp install
pnpm exec vp dev
```

Set `DATABASE_PATH=.data/memories.sqlite` relative to the worktree root. Dev creates a new file
if needed and applies pending migrations at startup. Never share a file across worktrees.
See [Authentication](#authentication) for Pocket ID. Set `OPENCODE_API_KEY` to an OpenCode Console
(Zen) service-account key and `TYPESAFE_API_KEY` for classification and label suggestions.
Title generation uses the Responses API at `https://opencode.ai/inference/openai/v1/responses`.

Svelte Inspector is enabled during `vp dev`. Hold **Alt+X** and hover over an element to see its
source location; click to open it in your editor, or right-click for the component stack. The
inspector is excluded from production builds.

### TypeScript and Svelte checks

Run both `pnpm exec vp check` and `pnpm exec vp run svelte-check`, as CI does.
Vite+ uses Oxfmt for TypeScript and Svelte components and Oxlint for TypeScript
and Svelte scripts. Run `pnpm exec vp fmt src` to format source files. When Git
hooks are enabled, `vp staged` formats and lints staged files before commit.

The second command uses TypeScript 7.1 and Svelte's experimental
[content mapper](https://github.com/sveltejs/language-tools/tree/master/packages/svelte-check#typescript-7-experimental)
for component props and template expressions, plus Svelte and CSS diagnostics.
Type route and hook exports explicitly using `./$types` and `@sveltejs/kit/hooks`.

Oxlint cannot run content mappers yet. The root TypeScript project uses a generic
component declaration for imports. [tsconfig.svelte.json](tsconfig.svelte.json)
replaces that fallback with the mapper. Editors that discover only `tsconfig.json`
need Svelte language support for components. If your editor supports selecting a
project, use `tsconfig.svelte.json` with TypeScript 7.1 and allow the mapper only in
a trusted workspace. For compiler diagnostics alone, run
`pnpm exec tsc -p tsconfig.svelte.json --noEmit --runExternalCode`.

### Mock mode

To run the app without accounts, API keys or network access:

```sh
pnpm exec vp run dev:mock
```

`dev:mock` loads [.env.mock](.env.mock) and starts [MSW](https://mswjs.io) inside the dev server.
MSW answers every external HTTP request the server makes. A request without a mock fails instead of
leaving the machine.

- **Pocket ID:** "Continue with Pocket ID" signs in at once as the approved mock account.
- **OpenCode:** a title is the memory's first line. A reflection is a fixed text that cites the
  selected cards. Request proposals generates a cited pair, then suggests an eligible addition to
  an active theme when available.
- **TypeSafe:** a label is suggested when its name appears in the memory. The card type is the
  first of memory, idea or note that the text mentions, otherwise note. Cards are related when
  they share at least two words of six or more letters.

`dev:mock` requires `DATABASE_PATH=.data/mock.sqlite`. It persists between runs. To reset it,
stop the dev server and remove only that file and its `-wal`, `-shm` and `.lock` siblings.

The mocks live in `src/mocks`. `src/hooks.server.ts` installs them before auth discovery.
Production builds contain none of their code. `src/mocks/mocks.test.ts` runs
the app's real provider calls against the mocks, so it fails when a request changes in a way they
cannot answer.

### Browser checks

After installing dependencies, run this once and repeat it after a Playwright upgrade.

```sh
pnpm exec playwright install --with-deps chromium webkit
```

Run **`pnpm exec vp run test:ui`** from the repository root. Each test starts the app in
its own temporary directory under `.data/`, signs in through **Continue with Pocket ID** and
uses the local provider mocks. It gets a fresh browser context and SQLite board. The server
uses only the mock configuration and removes its directory on exit, including after a failure.
Your `.env`, normal mock board and snapshot stay separate.

For manual checks or other runners, `node e2e/server.ts` serves the same
[four fictional memories](e2e/seed.ts) at `http://127.0.0.1:5191`. Open a fresh private
session. **Lantern ferry** belongs to both active themes. **Pocket tide map** starts offscreen
at the test's 1280px desktop width. Hidden and proposed themes should stay out of the filter.
Stop with Ctrl+C and restart for a fresh board or changed source. Keep this server on loopback.
Set `UI_TEST_PORT=5291` to change the port. The suite uses the base port and the next port
for its two workers and refuses to reuse running servers.

#### Reviewing a UI change

Run `pnpm exec playwright show-report` locally. For CI, download **board-browser-report** from
the **Browser checks** workflow within seven days, extract it, and pass the extracted directory
to the same command. The report includes screenshots on success and a trace and screenshot on
failure. Only attach fictional data to reviews.

- Check the phone and desktop screenshots for clipped text, distracting overlaps, and whether
  the selected view and next action are clear. Playwright checks hit targets, visible controls,
  focus, saving, history and filtering. The keyboard simulation reduces the visual viewport to
  400 CSS pixels. Axe checks selected states for automated WCAG A and AA violations.
- On a physical phone, try both views one-handed. Check reach, the real keyboard, safe areas,
  and whether Save and Cancel stay usable. Check focus order and announcements with a screen
  reader. Record the device, browser and any checks still outstanding.
- For sharing changes, also try the installed app from the [Android Share sheet](#receive-shared-text-and-links)
  with fictional text and a link. The automated test starts at the incoming URL.

### Local development snapshot

To work on a **disposable local copy**, use an unmodified [Export](#export) JSON file.
The seeder accepts v4 and older v3 files (which contain no relationship decisions).
Keep it private and outside the checkout. From the worktree root in a clean shell without app
configuration (in particular, no exported `DATABASE_PATH`), run:

```sh
vp run db:seed -- /absolute/path/to/memories.json
vp run dev:snapshot
```

Open `http://localhost:5174` in a fresh private browser session and choose **Continue with Pocket ID**.
This runs mock mode on a separate origin with automatic sign-in. Keep it on localhost; **do not
share, tunnel or deploy it**. Changes persist only in `.data/snapshot/board.sqlite`, separate from
the normal and mock boards. The server requires an existing snapshot. Do not set `DATABASE_PATH`
to it. Like any board, it can also leave private data in the browser cache.

Seeding validates the whole export, replaces the fresh database's default vocabulary (including
unused definitions), and copies active and archived cards with their original Markdown, IDs,
positions, timestamps and ordered label assignments. Links are checked against the Markdown.
V4 also restores owner decisions. Rejections still suppress new suggestions until undone;
archived pairs stay hidden until both cards are active.
**Pending captures are counted and skipped**, not published or queued. Keep the source JSON or
export again after they finish. No accounts, sessions, analytics or worker state are imported.
There is no network pull, merge, sync or production restore.

The command requires local storage with hard links and refuses an existing `.data/snapshot`
directory. To start over, stop the server, close the private session and move or delete **only**
that entire directory, including any sidecars or interrupted staging files. Then seed again.

## Explore existing cards

Choose **Explore** on a canvas card, or **Explore from here** while reading it. TypeSafe
suggests related cards, including complementary perspectives and counterpoints. Choose up to
eight cards and optionally add a question, then choose **Reflect**. You can also search the pile
and add cards yourself. For larger piles, related suggestions consider a bounded shortlist of
24 cards; the dialog reports when only part of the pile was considered.

Manual and confirmed links get first consideration, but TypeSafe still judges their usefulness.
Explore mixes current local semantic matches with text, question, label and recency matches.
Without current evidence, it uses the same text, label and recency fallback. Rejected pairs are
excluded in both directions before ranking, even when local discovery is off. You can still add
either card yourself for reflection.

Reflections separate observations from new possibilities and reference the selected source
cards. Change the context or use a suggested question to reflect again. **Save as new card**
opens capture with an editable title, type and Markdown, including source links. After Save, the
classifier uses the idea and its source-card context; source labels are not automatically copied.
Saving or canceling returns to the exploration. Close it to reveal the latest saved card.
Saved source links reopen the original card using `?memory=<card UUID>`.

Exploration uses the existing `TYPESAFE_API_KEY` and `OPENCODE_API_KEY`. Nothing is written until
you save a card, apart from private analytics. Exploration sessions are temporary and close when
you leave the board.

Private analytics now track related-card/reflection runs, latency, token usage, context/result
counts, draft selection/cancellation, and saved ideas. The database views
`analytics_ai_exploration_daily` and `analytics_ai_exploration_funnel` summarize activity.
Supplied idea titles are measured separately from newly generated titles. Question and card
text are not stored in these analytics. See [Database schema](DATABASE_SCHEMA.md#exploration-analytics).

## Offline related memories (optional)

For a **local development board only**, close the dev server and run these commands from the
worktree root. They don't read `.env`, contact a provider, download models, or change Explore,
capture, layout or startup. The board is opened read-only. Use an existing `.data/NAME.sqlite`
file, for example a [mock board](#mock-mode) with a few saved cards. To use a
[local development snapshot](#local-development-snapshot), replace `.data/mock.sqlite` in both
commands below with `.data/snapshot/board.sqlite`. Its embedding cache stays in the snapshot directory.

Supply a trusted local copy of Jina AI's
[jina-embeddings-v5-text-nano-text-matching](https://huggingface.co/jinaai/jina-embeddings-v5-text-nano-text-matching)
with `tokenizer.json`, `onnx/model.onnx` and `onnx/model.onnx_data` from the same revision.
This is a provisional candidate, not a quality recommendation. The weights aren't bundled;
[CC BY-NC 4.0](https://creativecommons.org/licenses/by-nc/4.0/) requires attribution and limits
use to noncommercial purposes. Contact Jina AI about commercial use. Keep model files outside
version control. Only use models compatible with the adapter's input, output and pooling recipe.

```sh
# One-time local CPU tooling setup (Python 3.13; pip needs a package source or local wheels)
python3 -m venv .data/embedding-runtime
. .data/embedding-runtime/bin/activate
python3 -m pip install onnxruntime==1.32.0 tokenizers==0.22.2

# Offline from here. Use the same model directory for both commands.
node scripts/embeddings.ts index .data/mock.sqlite /path/to/model
node scripts/embeddings.ts related .data/mock.sqlite /path/to/model CARD_UUID 5
```

Replace `CARD_UUID` with the ID from a card link. `related` returns IDs, titles and cosine
scores in descending order (default 10, ties by ID). It skips the seed and any missing, stale,
archived or deleted cards. No Python process runs for lookups or unchanged inputs. Rerun `index`
after edits, restores or model changes; a stale or missing seed can't be queried.

`index` encodes `Document: ` followed by title, a blank line and Markdown, truncated to 8,192
tokens, taking the last token's hidden state. It fingerprints the input, adapter, tokenizer,
ONNX graph and weights. Keep them unchanged during each run. Both commands scan the board in
memory and hash the model files; intended for small boards, not a request path. Keep output and
`<board>.embeddings.sqlite` private. This disposable cache holds card IDs, fingerprints and
vectors, not card text. A successful index drops inactive rows. To reset it, remove only that
sidecar while both the commands and server are stopped, then run `index` again or restart
with automatic indexing enabled.

### Automatic local indexing

Off by default. From the worktree root, activate the Python environment above and opt in
for the server process with **both** shell variables:

```sh
LOCAL_EMBEDDINGS=true LOCAL_EMBEDDING_MODEL=/path/to/model pnpm exec vp run dev:mock
```

In a checkout only the local board paths supported by the CLI are eligible. The server uses the same
private sidecar. Use the same prefix for `dev:snapshot` or `node build` in a full local
checkout. The Node adapter starts indexing at server startup without a browser.
Vite dev initializes server hooks on the first request (a local `curl` is enough); no tab
needs to stay open. The default image omits the worker scripts, Python and weights. See
[Coolify production indexing](COOLIFY.md#optional-production-indexing) for the separate CPU image,
private model provisioning and shorter token window. Local discovery can inform
[Explore](#explore-existing-cards), but never changes placement.

One worker backfills published active cards and batches board changes for one second. It
reuses unchanged title and Markdown, prunes archived and deleted cards, and catches up on
changes made during inference. It doesn't poll or download models. Model and adapter file
metadata are checked on each pass; changes trigger a fresh content hash. Stop the server
before replacing files, running the CLI, or changing settings. Restarting always checks
the entire index. Failed updates log a generic warning and retry after one minute, doubling
the delay to at most an hour on repeated failures. The board stays usable. As with the CLI,
use a small board: each update runs one CPU inference process for all missing vectors
(15-minute timeout, 128 MiB output limit).

After indexing, the worker ranks up to 24 other active cards per seed by cosine similarity
and saves this directional evidence in the **board database**. Moves reuse the rankings.
Changing a card’s kind or labels refreshes its evidence without re-encoding unchanged text.
The server reads only matching results from a completed pass; while indexing is off, starting
or retrying, owner links and rejections are still available. Removing the sidecar does not
remove [relationships](DATABASE_SCHEMA.md#relationships).

To compare already-computed rankings using blind owner judgments, see
[Offline evaluation](OFFLINE_EVALUATION.md).

### Optional background TypeSafe judgment

**Off by default.** Local indexing alone sends nothing to TypeSafe. To opt in, set these
additional shell variables for the server process, with local indexing enabled and a
`TYPESAFE_API_KEY` configured. Restart to apply changes. Try this first with `dev:mock`:
the tracked TypeSafe mock uses shared words instead of calling the provider.

```sh
TYPESAFE_BACKGROUND_JUDGMENT=true TYPESAFE_JUDGMENT_DAILY_CENTS=1 \
  LOCAL_EMBEDDINGS=true LOCAL_EMBEDDING_MODEL=/path/to/model pnpm exec vp run dev:mock
```

Outside mock mode this **proactively sends private content, including existing memories**,
even when no browser is open. Each request sends two active cards' titles (first 250 UTF-16
code units each) and Markdown (first 2,000 each), not IDs, labels, positions or owner choices.
The top eight local neighbors per seed are eligible, nearest ranks first across seeds.
A pair is judged once in canonical order, not once per direction. Already decided pairs
are skipped. A board change cancels pending work; it cannot retract text already sent.

Jev 1.14 estimates usefulness and classifies the possible link as shared theme, complement,
tension or evolution. The kind is a hypothesis, not a confirmed link. On the next read, up
to three undecided matches at or above 0.7 usefulness move forward in probability order.
The rest keep their local order; nothing is filtered out by the model. Local cosine scores
and owner decisions stay separate. No generative calls. Unset the flag and restart for
local-only ordering. Cached judgments remain in SQLite and are reused only for the same
sent text, model, recipe and mock/live mode.

For **no daily spending cap**, set `TYPESAFE_BACKGROUND_JUDGMENT=unlimited` and leave
`TYPESAFE_JUDGMENT_DAILY_CENTS` unset (not even an empty value). This can process the entire
eligible backlog and incur charges. It still counts attempts, reuses cached judgments and
respects owner decisions. Switching to a cap counts attempts already made that UTC day.

For `TYPESAFE_BACKGROUND_JUDGMENT=true`, the daily limit must be **1–99 whole US cents**.
Missing, invalid or conflicting settings disable judgment rather than enabling unlimited use.
This is a per-board request cap, not an account billing control. It allows **three attempts
per cent per UTC day**, conservatively assuming the full 65,536 input tokens per call at
[Jev 1.14's published $0.042 per million input tokens](https://docs.typesafe.ai/go/models)
and free output. Recheck pricing before enabling. Each attempt is charged against this
allowance before sending, even on failure, cancellation or restart. Exhaustion pauses until
UTC midnight. A provider failure leaves local discovery usable and pauses judgment until
the next successful discovery pass or restart. Other TypeSafe uses (capture and interactive
Explore) do not share this limit. No live processing is enabled by installing the update.

### Try a hybrid Explore shortlist offline

```sh
node scripts/embeddings.ts hybrid .data/mock.sqlite /path/to/model CARD_UUID "What about winter storage?"
```

This read-only command lists up to 24 candidate IDs and titles for one active seed, **before**
TypeSafe judgment. The optional question affects text matching only; like the output, it can be
private (shell history and process arguments). The command never runs Python. It uses the same
local model files and cache checks as `related`. Missing cache or no current seed vector gives
the text, label and recency shortlist. Edited cards can still qualify by their current text, labels or
recency, never by an outdated vector.

For the first 16 places, add the reciprocal ranks of positive text/label matches and the top 24
semantic neighbors. Ties keep the text ranking. Fill up to eight more places by recent edits.
This is a candidate heuristic, not a relevance score or an owner decision.

Unlike this offline command, [online Explore](#explore-existing-cards) also applies owner
decisions and reads precomputed relationships. It never runs local inference or hashes model
files during a request.

## Tags and topics

Choose **Tags & topics** in **Board tools** to create, edit, merge or delete labels. **Tags** are broad areas;
**topics** are specific subjects. Both have an editable enrichment description explaining what
belongs and what does not. Descriptions are optional; without one, AI uses the label's name.
AI reads the current database vocabulary on the server and suggests up to five tags/topics total.
Only labels with a probability above 0.6 are suggested. Title generation uses low reasoning effort.

The default broad tags distinguish personal **Project** work (mainly software), **Job** matters
(employment and work as a software engineer), **Web development** (websites and web apps in any
context), and **Personal development** (deliberate self-improvement in life or at work).
Fresh databases seed these definitions once. Imports preserve the complete source vocabulary.

Card editing has separate tag and topic selectors. New labels are created in the
manager, not implicitly by typing into a card. Names are unique across both types, ignoring case.
Renaming or changing a label's type updates assignments on all cards, including archived cards.
Deleting a label requires confirmation and removes only its assignments, never the cards.

**Merge tags** and **Merge topics** replace one or more labels with a new or existing label of the
same type. Confirming removes the source definitions and gives each affected card one copy of the
target, including archived cards. Label changes refresh both labels and card snapshots after commit.

Use **Missing descriptions** or **Unused labels** to review one group at a time. Counts cover
the whole selected type, including assignments on archived memories. **Skip** leaves an item
unchanged for later. **Stop** returns to the catalog. Only a save or a confirmed deletion changes
the current item. To combine several labels, use **Merge tags** or **Merge topics** and check
the destination and affected assignments before confirming.

## Managing Living Themes

In **Board tools**, open **Living Themes**. **Review pending proposals** walks through existing
suggestions without contacting OpenCode. Compare the readings and linked memories, then make a
decision or skip to the next item. **Stop** returns to the catalog. Opening one theme directly
keeps you on that theme after a decision.

To ask for new suggestions, choose **Ask for suggestions**. Check what will be sent to OpenCode,
then choose **Request proposals**. You still decide which proposals to accept.

## Finding memories

**Board** and **List** share the same search and filters. Use **Filters** for card types, tags and
topics. **Themes** filters by active Living Themes. Multiple choices in one group match any of those
choices. A memory must match every group in use. The list shows just the results. The board and
minimap fade other cards in place. **Fit** frames the matches and **Clear** removes all filters.
**Show on board** in a theme replaces the current selection with that theme and frames its cards.

The floating controls stay beside the + button at the bottom of both views. Look for a
bookmark beside a theme name on a memory. If it belongs to more than one, the number
shows how many others are linked. A matching theme takes priority when filtering.

Search matches literal text in titles, Markdown, tags and topics regardless of case. Switching views
keeps the query. Reloading clears it. Sort order and filter choices stay in this browser when
storage is available. After a merge, a former name such as “Vue” is still searchable wherever
it appears in the text or remaining labels. The board keeps no aliases for removed labels.

Use **New memory** (+) in either view. Save returns to the view you were using. Captures do not
inherit active filters or theme memberships. Returning from List reveals the latest capture
unless you explicitly located another memory or framed a set of results.

## Authentication

The board uses Better Auth with [Pocket ID](https://pocket-id.org), the shared passkey OpenID
Connect provider at `https://auth.homelab.einzelmensch.de`, through Better Auth's `genericOAuth`
plugin, and admits one account. Configure `BETTER_AUTH_SECRET`, `BETTER_AUTH_URL`, `OIDC_ISSUER`
(no trailing slash), `OIDC_CLIENT_ID`, `OIDC_CLIENT_SECRET`, and the approved account's Pocket ID
user ID (the `sub` claim) in `APPROVED_OIDC_SUB`.

Discovery supplies the endpoints and keys: the callback's RFC 9207 `iss` must match the issuer, the
ID token is verified against the provider's JWKS (signature, issuer, audience, nonce), and PKCE is
S256. In Pocket ID, create a confidential client with PKCE, allow only a group holding your user
(for example `app:memories`), and use this callback URL:

```text
<BETTER_AUTH_URL>/api/auth/callback/pocket-id
```

The first Pocket ID sign-in links to the board's existing user when the emails match (sessions from
the earlier GitHub sign-in stop working). Only the approved subject can be linked or created.

Every card and enrichment remote function requires the approved session. The board itself remains a
single shared dataset without ownership columns.

The page reuses the server-validated user instead of making another client session request. Browser
caches are scoped by user and only opened after authentication. Signing out clears cached card rows
and closes the board in other open tabs. Cached cards are private data stored on this device.

## Browser cache

On repeat visits, cached cards and the saved viewport appear while the server snapshot loads. The
server subscribes before the initial read, including on reconnect. Server snapshots reconcile edits and deletions into the
local collection; successful edits also update it immediately. Captures are never inserted
optimistically. Only the finished card enters the cache through live sync.

Writes always require a connection and validated server access. There is no offline write queue.
Dragging and layout previews stay in Svelte Flow until saved; failed moves revert to confirmed cards.
If OPFS is unavailable, the app uses an in-memory collection and reports that caching is unavailable.
Multiple tabs coordinate SQLite access through TanStack's browser coordinator.

SQLite runs in a bundled worker with a separate WASM asset; Vite emits both for deployment.
HTTPS (or localhost) is required. The unused PowerSync extension download in
`@journeyapps/wa-sqlite`'s install script is deliberately disabled. Bump
`schemaVersion` in `src/lib/card-collection.ts` when the cached card shape changes to reset and
refresh the local replica. Browser storage can be evicted; the server file remains the source of truth.

## Deployment

The web app manifest supports home-screen installation and a **New memory** shortcut at
`/?action=new-memory`. The + button uses the same URL with shallow navigation; browser Back closes
capture and Forward reopens it. Direct launches return to the board on Back, and sign-in
preserves the capture URL. Reloading or closing capture discards its unsaved draft.

### Receive shared text and links

On supported Android browsers, install the HTTPS app and choose **Pile of Memories** from another
app's Share sheet. Shared titles, text, and links open in the existing capture dialog for editing;
**Save** uses the same durable background flow. Files and images are not accepted.

Shared content prefills the normal capture dialog. The incoming parameters remain in the URL through
sign-in, then are removed when the dialog opens. Editing, saving, and cancellation work
as they do for any new memory. Reloading or closing capture discards unsaved content. Shares over the
8,000-character capture limit stay intact for editing and must be shortened before continuing.

The manifest uses Web Share Target with a GET launch at `/?action=new-memory` and fields
`share_title`, `share_text`, and `share_url`. For a browser smoke test, open
`/?action=new-memory&share_title=Read%20this&share_text=A%20note&share_url=https%3A%2F%2Fexample.com`.
Test while signed out, sign in, edit, then save or cancel. Confirm that saving creates one card
containing the text/link without a layout preview. Reload or reopen
capture after cancellation and confirm that the shared content does not return.
Existing Android installs may need a manifest update or reinstallation to register the share target.
Verify the native Share sheet on a physical Android device after deployment; iOS installed web apps
do not support this incoming share target.

### Installation and runtime

Install the deployed HTTPS site from the browser's install/add-to-home-screen menu. Manifest
shortcuts depend on the platform (supported on Android, not as custom long-press actions on iOS).
An iOS Shortcut can open the capture URL instead. There is no service worker or offline app shell;
opening the app, authenticating, and saving memories still require a connection. The SQLite cache
speeds up card loading after authentication.

The Node server starts one capture worker per process at runtime, not during the build. It polls
SQLite for committed work. Each provider attempt has a 60-second deadline; failures retry after
5 and 20 seconds, then publish fallback metadata. Missing credentials go directly to fallback.
See [Coolify operations](COOLIFY.md#capture-worker) for restart and monitoring guidance.

Live queries require the Node adapter and a persistent runtime: each open tab holds an unbuffered
`text/event-stream` response and an in-process subscription. SvelteKit sets
`Cache-Control: no-store`, sends a keep-alive comment every 30 seconds, and owns client connection
sharing and stream cancellation. The client restarts a stream that ended cleanly, such as one cut by
a server restart.

### Self-hosting

`vp build` writes a standalone Node server to `build/`. Run it with `node build` (or
`vp run start`). `PORT` defaults to 3000, `BETTER_AUTH_URL` must match the public origin, and the
Pocket ID callback stays `<BETTER_AUTH_URL>/api/auth/callback/pocket-id`.

The included `Dockerfile` runs as the non-root Node user. Mount a writable local volume at
`/data`, use one process, and stop the old release first. A production start requires an
existing migrated file. Use [COOLIFY.md](COOLIFY.md) for the initial PostgreSQL import,
preview isolation, migration safeguards, off-host backups and recovery. The health check
uses Node, not curl. Keep proxy buffering off and preserve the public Host header.

### Verification

```sh
set -a; source .env.mock; set +a
pnpm exec vp check
pnpm exec vp run svelte-check
pnpm exec vp test run
pnpm exec vp build
```

The SQLite tests create temporary databases. To exercise the one-time importer too, run a
**fresh disposable** PostgreSQL 18 Alpine container as in [.github/workflows/container.yml](.github/workflows/container.yml).
Set `IMPORT_TEST_PORT` to its loopback port for one test run. The test only uses the fixed
fixture credentials and empty `memories_import_test` database, not the application's environment.

#### Generated board checks

`pnpm exec vp test run` includes the [TanStack Oracles](https://tanstack.com/oracles/latest/docs/intro)
checks in `*.property.test.ts`. After loading `.env.mock` above, run just these checks or explore
more inputs with a seed you can share.

```sh
pnpm exec vp run test:oracles
ORACLE_SEED=314159 ORACLE_RUNS_MULTIPLIER=3 pnpm exec vp run test:oracles
```

The [Container workflow](.github/workflows/container.yml) runs these checks with the other tests.
Each property combines seed 42, a fresh seed and targeted histories. They cover phone shares,
overlapping filters, placement, save receipts, worker recovery and owner decisions. They use
fictional memories, disposable SQLite files and a controlled clock for retry deadlines.
[Browser checks](#browser-checks) cover the UI journeys separately.

To reproduce a failure from the logs, keep the counterexample, commit and lockfile. From that
checkout, load `.env.mock` as above and copy the whole command after **Replay** including the
seed, path, property, unit and quoted test pattern. If only **Rerun** appears, use that command
instead. Both use `oracle-replay`, which fails if no matching test ran. Replay before changing
the generator, then verify the fix and keep a useful counterexample in the property's `fixed` cases.

Each property's `ORACLE_SEED` log line shows its fresh seed. Setting `ORACLE_SEED` alone uses that
seed across all properties and reruns their campaigns. Shrinking can produce a different example.

Tests use `vite-plus/test`. Keep `vitest` as a direct dev dependency because `oracle-gaps`
imports `vitest/config` from the project. CI checks that it matches Vite+'s bundled version.

[Upgrade Vite+, Vite and Vitest together](https://viteplus.dev/guide/upgrade-project) with
`pnpm dlx --package=vite-plus@VERSION vp migrate --no-interactive`, replacing `VERSION` with
the desired Vite+ release. Review the catalog and lockfile changes together and run the checks
above. To realign the installed release, run `pnpm exec vp migrate --no-interactive`.

To audit a rule, try deliberate source mutations outside the normal test run.

```sh
pnpm exec oracle-gaps --package . --source src/lib/shared-memory.ts,src/lib/server/placement.ts --seed 42 --contexts 3 --no-store
```

Check the source scope and passing baseline in the linked `summary.md`. The tool can finish
successfully with gaps. Count only reproducible violations as detections. Review survivors,
crashes, timeouts and unowned functions separately. The in-test calibrations check whether a
law rejects a deliberately wrong observation. A mutation audit tests modified copies of the source.
