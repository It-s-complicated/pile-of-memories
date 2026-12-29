<!-- intent-skills:start -->

## Skill Loading

Use the repository’s installed Intent. If it is unavailable, report the missing dependency instead of downloading a replacement.
Before editing files for a substantial task:

- Run `pnpm exec intent list` from the workspace root to see available local skills.
- If a listed skill matches the task, run `pnpm exec intent load <package>#<skill>` before changing files.
- Use the loaded `SKILL.md` guidance while making the change.
- Monorepos: when working across packages, run the skill check from the workspace root and prefer the local skill for the package being changed.
- Multiple matches: prefer the most specific local skill for the package or concern you are changing; load additional skills only when the task spans multiple packages or concerns.

<!-- intent-skills:end -->

# AGENTS.md

## Project Direction

Pile of Memories is a personal spatial memory board.

The first product loop is intentionally small:

- create memory cards
- move cards around a canvas
- cluster ideas visually
- persist cards in the server’s local SQLite database

## Tech

- Vite+ + SvelteKit 3 / Svelte 5
- Svelte Flow for the canvas
- Node 26 node:sqlite + Drizzle (one server on Coolify)
- pnpm for package management

Memory cards are Svelte Flow nodes with `type === "memory"`.

## Constraints

- Keep changes small and app-shaped. Before coding, state the behavior needed today and check the platform, installed framework and library APIs, and existing app code. Reuse what fits.
- Prefer Svelte Flow APIs over custom canvas code.
- Prefer Zod schemas with inferred types over hand-written runtime validators and type guards.
- Test observable behavior, not implementation details. Never reproduce the production algorithm to compute expected results. A behavior-preserving rewrite should leave tests green.

## Pull requests

- Use the [PR template](.github/pull_request_template.md) even when creating a PR from a CLI or agent. For each custom alternative to existing functionality, new dependency, or substantial new abstraction, explain in the PR body what simpler option was considered, which requirement it misses, and why the added cost is justified. Write “None” if there are no exceptions.

## Code Review Rules

For every diff or PR and before marking work ready, use the project’s
[evidence-review skill](.agents/skills/evidence-review/SKILL.md).
Keep reviews read-only; the setup and verification commands below are for
implementation or an authorized isolated environment, not the author’s checkout.
Assign one role per independent reviewer; if alone, do two separate passes.

**Correctness:** Use the disposable board for the relevant checks.

- **Live edits:** Delay a snapshot or change data in a second session. A partial
  cache must not erase saved links. Recheck destructive or replacement writes
  against current server state and keep the draft on conflict.
- **Capture and placement:** Failed saves keep the draft. Lost acknowledgements
  and worker retries must not duplicate or overwrite a memory. Only finished
  cards appear. Publication must not move existing cards. During manual
  preview it invalidates Apply and defers reveal. Only the saving tab pans,
  preserving zoom.
- **Discovery and AI:** Check that owner decisions survive recomputation and
  late replies, and undo uses only current evidence. With mocks, verify what
  private data leaves the board, what authorizes background calls and how
  retries, failures and cache reuse affect spending.

**Simplicity:** Check the installed Svelte Flow APIs before accepting custom
viewport coordination. Block implementation-coupled tests and missing or
unsupported “Simplicity exceptions”. Before a PR exists, flag what to document.

Give **Approve** or **Request changes** per role. Either can block.
Cite the location, evidence, impact and smallest fix; separate suggestions.

The skill is a tracked install from `RNGesus/agent-skills`, pinned in
`skills-lock.json`. Update it upstream, not in this copy.

## Guidance Map

- When changing capture, placement, or reorganization, read [GUIDED_MEMORY_PLACEMENT.md](GUIDED_MEMORY_PLACEMENT.md).
- When changing visual design or background cluster labels, read [DESIGN.md](DESIGN.md).
- For board UI changes, run `pnpm exec vp run test:ui` and review the [browser checks](README.md#browser-checks) screenshots. Extend the relevant journey with role or label locators and retrying assertions. Keep browser tests on the disposable fictional board.
- When changing discovery or background judgments, read [Relationships](DATABASE_SCHEMA.md#relationships) and [Optional background TypeSafe judgment](README.md#optional-background-typesafe-judgment).
- When changing persistence or schema, read [DATABASE_SCHEMA.md](DATABASE_SCHEMA.md) and [README.md — Browser cache](README.md#browser-cache).
- When running locally, configuring authentication, or deploying, read [README.md — Development](README.md#development), [Authentication](README.md#authentication), and [Deployment](README.md#deployment).
- When adding or changing a request to an external service (Pocket ID, OpenCode, TypeSafe), update its mock in `src/mocks`; read [README.md — Mock mode](README.md#mock-mode).
- For Coolify deployment, migrations, backups and recovery, read [COOLIFY.md](COOLIFY.md).
- When deciding product scope, read [PRODUCT.md](PRODUCT.md), which separates current behavior from future direction.

## Agent Tools

- When creating, editing, or analyzing Svelte components or modules, use the `svelte:svelte-code-writer` and `svelte:svelte-core-bestpractices` skills for documentation lookup and validation.
- Discover tools by the specific capability needed; filter tool metadata by name or description and return only matching entries.
- Locate files and symbols with `rg --files` and `rg -n`, then read the relevant line ranges. Keep source and documentation reads in separate outputs; narrow any truncated read before retrying.

<!--VITE PLUS START-->

# Using Vite+, the Unified Toolchain for the Web

This project is using Vite+, a unified toolchain built on top of Vite, Rolldown, Vitest, tsdown, Oxlint, Oxfmt, and Vite Task. Vite+ wraps runtime management, package management, and frontend tooling in a single global CLI called `vp`. Vite+ is distinct from Vite, and it invokes Vite through `vp dev` and `vp build`. Run `vp help` to print a list of commands and `vp <command> --help` for information about a specific command.

Docs are local at `node_modules/vite-plus/docs` or online at https://viteplus.dev/guide/.

## Review Checklist

- [ ] Run `vp install` after pulling remote changes and before getting started.
- [ ] Run `vp check` and `vp test` to format, lint, type check and test changes.
- [ ] Check if there are `vite.config.ts` tasks or `package.json` scripts necessary for validation, run via `vp run <script>`.
- [ ] If setup, runtime, or package-manager behavior looks wrong, run `vp env doctor` and include its output when asking for help.

<!--VITE PLUS END-->

## Auth for local development

Prefer mock mode when the task needs neither the real board nor real model output: run `vp run dev:mock`, and "Continue with Pocket ID" signs in without an account.

To pass the auth check against the real services: with the agent browser open a browser that the user can access and log in to.

## Database safety

- Use local worktree files under `.data/`. Tests create their own disposable files. Never copy a production database or credentials into development or PR previews.
- Only the one-off importer uses PostgreSQL. Do not source an inherited `.env` for an import, or run the importer, a backup restore, deployment or cutover against production without explicit approval. See [COOLIFY.md](COOLIFY.md).
- Do not push preview branches until production credentials and database URLs are removed from preview configuration. Keep each preview on its own Coolify-managed volume.
