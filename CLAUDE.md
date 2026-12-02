## Agent skills

### Issue tracker

Issues live in this repo's GitHub Issues (uses the `gh` CLI). See `docs/agents/issue-tracker.md`.

### Triage labels

Default canonical labels: `ready-for-agent`, `ready-for-human`. See `docs/agents/triage-labels.md`.

## Working in this repo

### Layout

`api/` — Express + Postgres, deployed to Cloud Run (Postgres on Neon). `mobile/` — Expo / React Native (Expo Router),
which is also what serves the web client. Product intent lives in `PRODUCT.md`.

### Hosting

**There is no GitHub Pages and no static-site host.** Everything is on Cloud Run (project
`mixtape-party`, region `us-west1`), deployed by Cloud Build on push to `main`:

| Hostname | Service | Source |
| --- | --- | --- |
| `api.mixtape-party.com` | `mixtape-party-api` | `api/` |
| `mixtape-party.com` | `mixtape-party-web` | `mobile/` |

The web service (`mobile/server.js`, Express) serves the marketing landing page at exactly `/` from
`mobile/landing.html` (+ `mobile/landing-favicon.svg`), and hands everything else to the Expo web
export (`/join/ABC`, `/round/<id>`, the app itself). The landing page is a standalone HTML file,
not an Expo route. It used to be a GitHub Pages site under `landing/` (#154); #157 moved it and
deleted the Pages workflow and `CNAME`. Don't recreate them. A design or copy change to the landing
page is an edit to `mobile/landing.html` and ships like any other change (push to `main`).

DNS is at GoDaddy (human-only). Design source of truth is `DESIGN.md`.

### Shipping

Solo project, one agent working one issue at a time. **No branches, no pull requests** — commit
straight to `main`. Cloud Build (`cloudbuild.yaml`) migrates and deploys `main` to Cloud Run, so a push *is* a production deploy. Put the issue
number in the commit subject (`Add the thing (#55)`) and close the issue after pushing. Rollback
is `git revert` plus a push.

Don't open a PR unless asked. `main` has no branch protection and nothing runs on PR or push, so
a PR here reviews nothing and only leaves the local clone stale after merging.

Pause and ask before pushing when the change is a schema migration against real data, or an auth
change that could lock the owner out of the app.

### The gate

`.githooks/pre-push` runs typecheck + unit tests in both `api` and `mobile` on every content
push; delete-only pushes skip it. It refuses to push while tracked files under `api/` or `mobile/`
differ from `HEAD`, since the suites run against the working tree, not the pushed commits. This hook is the *only* thing standing between a bad commit and
production — treat a red hook as a blocked deploy, not a nuisance.

`core.hooksPath` is local git config that no fresh clone inherits, so `api`'s `prepare` script
re-points it on every `npm install`.

### Commands

| What | Where | Command |
| --- | --- | --- |
| Unit tests | `api`, `mobile` | `npm test` |
| Integration tests | `api` | `npm run test:integration` |
| Typecheck | `api`, `mobile` | `npm run typecheck` |
| Dev server | `api` | `npm run dev` |
| Run migrations | `api` | `npm run migrate` |

Two runners, on purpose: `api` on vitest, `mobile` on jest-expo — only Expo's preset gets a test
through React Native's untranspiled source.

`api`'s unit tests need no local database — each file boots a throwaway embedded Postgres
(`api/src/__tests__/embeddedPg.ts`). Integration tests call real third-party APIs; most need real
credentials. The YouTube Music and Bandcamp contract tests run in CI, daily, via
`.github/workflows/music-service-contract.yml` (one matrix leg per service).

`embeddedPg.ts` owns port selection and the timeouts around cluster start/stop — read its comment
before touching it. Getting that wrong surfaces as an entire unrelated test file failing at
startup, not as an obvious bug in that file.

### Config and secrets

`api/.env.example` documents every environment variable and where to obtain it — it is the source
of truth for local setup. Production values live in Google Cloud Secret Manager (project `mixtape-party`, not the default
`gcloud` project) and are bound to the `mixtape-party-api` Cloud Run service. Cloud Scheduler drives the notification sweep (`POST /internal/sweep`, every minute).
