# Imbroglio

Automated privacy policy and terms of service analysis. Reads policy documents,
extracts specific data practices with verbatim supporting quotes, scores them
against a published versioned rubric, and monitors them for changes.

CS 4360 Senior Experience, Fall 2026, by Hydrated Homies for Human Data Rights
(Gage Gunn, Sam Holton, Alex Kimoni, Jaiden Searle). The proposal, requirements
and design specification live in the team Notes repo.

## Status

Prototype, hosted on Railway + Supabase behind a shared password.

Working:

- **Discovery and extraction:** finds a site's privacy policy and terms of
  service (link text, href patterns, common paths, headless-browser fallback,
  iframe follow), follows privacy "hub" pages through to the real policy,
  extracts clean text, hashes it, and stores every version. On a random sample
  of ToS;DR services it finds a privacy policy for about 80% of the sites it
  can reach.
- **Analysis:** Claude reads each document against the rubric (v0.3 with
  scorer s3 since Nov 17, 14 checks across 7 categories) and must quote the
  document for every answer. Each quote
  is checked against the stored text before it can count, and the document's
  own words are what gets stored and shown. Plain code then turns the findings
  into a rating per category (`scorer.py`, no model involved). A document whose
  text was already analyzed for another site reuses those findings instead of
  calling the model again. LLM spend has a daily cap, checked and reserved
  in one step so two workers can't both spend the last of it.
- **Job queue + worker:** new sites are queued and analyzed by a separate
  worker service; cached sites are served straight from the database. The
  worker also rechecks stored documents for changes on a schedule
  (`RECHECK_DAYS`, detect-only, no model calls), rates documents whose
  analysis waited for the budget, and reads a changed document again when a
  sentence its rating quotes is gone (`cli changed` lists them).
- **Read API v1**, served by the Railway API service (docs generated at
  `/v1/docs`). It is not open to the public: every route except `/healthz`
  needs the shared password (HTTP basic auth). Visitors reach it through the
  website's server, which adds the password; the only routes the website
  passes straight through for browsers and the extension are
  `imbroglio.io/api/v1/lookup/{prefix}` and `imbroglio.io/api/v1/requests/{id}`.
  - `GET /v1/sites/{domain}`: documents, scorecard with quotes, analysis in
    progress, state
  - `POST /v1/requests` + `GET /v1/requests/{id}`: ask for an analysis and
    follow it (per-client rate limits and a daily cap)
  - `POST /v1/reports`: report a wrong rating, quote, or document (rate limited)
  - `GET /v1/sites`, `GET /v1/recent`: every rated site, and the latest ones
  - `GET /v1/changes`, `GET /v1/sites/{domain}/changes`: the sentences each
    policy added, took out or reworded, and the ratings that moved with them
    (`changes.py` compares the stored copies; no model calls)
  - `GET /v1/health`: queue, worker, recheck and budget numbers for the
    health watch (`.github/workflows/health.yml`), counts only
  - `GET /v1/lookup/{prefix}`: look a site up by a prefix of `sha256(domain)`,
    so clients like the extension never reveal which site a user is on. Each
    match carries its ratings (headline, tier and finding count per category)
    once analyzed
  - `GET /v1/search?q=`: find sites by name or domain, typos allowed
  - `GET /v1/learn`: what users can do about each kind of finding, plus general
    guides (draft content in `pipeline/imbroglio/advice.yaml`); every scorecard
    finding also carries its own `what_you_can_do`
  - `GET /v1/rubric`: every question, every allowed answer and the rating it
    leads to, and the scoring rules ([docs/rubric.md](docs/rubric.md))
- **Website:** Next.js app in `web/`, live at imbroglio.io, with the report,
  search and change history screens from the UX team's Figma design, a "How we
  score" page with the rubric and measured accuracy, "What you can do", an
  about page, and a disclaimer and "Report a problem" link on every page. See [web/README.md](web/README.md).
- **Browser extension:** `extension/`, Chrome (Manifest V3). Click the icon to
  see the current site's ratings. It looks sites up by hash prefix through
  `imbroglio.io/api/v1/lookup`, which adds the API password on the server, and
  only reads cached results; new sites are requested on the website.
- **Disputes:** "Report a problem" is a form on the site (`/report`, with the
  site filled in from a report page). Submissions go through `POST /v1/reports`
  into a `reports` table, rate limited per visitor, and are listed with
  `python -m imbroglio.cli reports`; a team member rereads each one against the
  stored document. The GitHub issue template (`.github/ISSUE_TEMPLATE/dispute.yml`)
  still works for people who prefer it.
- **Docs:** the rubric spec, an evaluation page with every measured figure, and
  a record of how the build differs from the design spec ([docs/](docs/README.md)).
- **Bulk import:** seed from the ToS;DR catalogue and run batches from the CLI.
- **Audit page:** reviewers mark found documents right or wrong, and misses as
  real misses or "no policy exists", producing a verified accuracy figure.
- **Calibration and label export:** compare scoring schemes on stored findings
  without new LLM calls ([report](docs/rubric-calibration.md)), and export
  findings as training data for the classifier work.
- **Spikes:** discovery feasibility (19/20, [report](pipeline/spike_a/results/report.md))
  and a TF-IDF classifier baseline on OPP-115 (macro F1 0.765,
  [metrics](pipeline/spike_b/results/metrics.md)).

Not built yet:

- rubric v1.0 (drafted, see [docs/rubric-v1.md](docs/rubric-v1.md))
- the classifier in the live pipeline, clause retrieval, confidence calibration
- a public change feed (rechecks already detect and store changes), and
  re-rating a policy that changed (`cli extract` does it by hand)
- ToS;DR comparison, request voting

## How it fits together

```text
 website / extension / researchers
              │  GET /v1/sites, /v1/lookup · POST /v1/requests
              ▼
   web service (pipeline/demo/app.py) ──── reads ────►  Postgres (Supabase)
              │ enqueue                                     ▲
              ▼                                             │ writes
   analysis_requests table ◄── claims jobs ── worker service (python -m imbroglio.worker)
                                               discover → fetch → extract → hash → store
                                               → LLM reads policy → verify quotes → score
```

The web service never fetches a website or runs a browser; only workers do.

## Repo layout

| Path | What |
| --- | --- |
| `pipeline/imbroglio/` | Python package: discovery, fetch, extraction, LLM analysis, quote checks, scoring, storage, queue, worker, API |
| `pipeline/imbroglio/rubric/` | Rubric versions (the checks the LLM answers) |
| `pipeline/imbroglio/migrations/` | Alembic database migrations (the schema lives here) |
| `pipeline/demo/` | Web service: prototype console, audit page, mounts the `/v1` API |
| `pipeline/tests/` | pytest suite |
| `pipeline/spike_a/`, `spike_b/` | Early feasibility spikes |
| `web/` | Next.js website |
| `extension/` | Chrome extension: ratings for the site you're on |
| `docs/` | Rubric spec, measured accuracy, calibration report, design changes ([index](docs/README.md)) |

## Setup

Requires Python 3.12+ and Docker.

```bash
docker compose up -d                 # local Postgres

cd pipeline
python -m venv .venv
.venv\Scripts\activate               # Windows   (macOS/Linux: source .venv/bin/activate)
pip install -r requirements-dev.txt
playwright install chromium
```

The database schema is created and upgraded automatically on first use. To run
migrations by hand: `alembic upgrade head` (from `pipeline/`).

## Run

From `pipeline/`:

```bash
# Web console + embedded worker -> http://localhost:8765
cd demo && python app.py

# One site from the command line
python -m imbroglio.cli analyze notion.so

# Bulk import
python -m imbroglio.cli seed-tosdr seeds/tosdr_rated.csv --rated-only
python -m imbroglio.cli batch seeds/tosdr_rated.csv --sample 100 --workers 4
python -m imbroglio.cli report

# Queue new sites for the production worker (crawls nothing locally; batch
# jobs wait behind every visitor request). Try --dry-run first.
python -m imbroglio.cli enqueue seeds/tosdr_rated.csv --limit 100

# Rate stored documents that have no findings under RUBRIC_VERSION yet. Skips
# held documents, text too long for one call, and documents that already
# failed twice; --force reads documents again even if they have findings
python -m imbroglio.cli extract --all --limit 50
python -m imbroglio.cli extract tiktok.com reddit.com

# Fetch stored documents again and record which changed (no model calls)
python -m imbroglio.cli recheck --dry-run --limit 20

# Problem reports from readers, and marking one reviewed
python -m imbroglio.cli reports
python -m imbroglio.cli reports --mark 12 withdrawn --note "quote not in document"

# Hold a stored document that is the wrong page: kept, but never shown,
# rated or rechecked. `held` lists them, `unhold` lifts one
python -m imbroglio.cli hold coinbase.com terms --reason "promo help article, not the terms"
python -m imbroglio.cli held

# Which rows of the scores table are from an older scorer. Read-only: the
# ratings are scored from findings when asked, so nothing reads that table
python -m imbroglio.cli scores-table

# A policy you fetched by hand, for a site whose bot protection blocks the
# crawler: save the page (Ctrl+S, HTML or text), then (--analyze rates it now)
python -m imbroglio.cli store-document canva.com privacy https://www.canva.com/policies/privacy-policy/ canva.html

# Stored documents that are another site's (they never name this one).
# Read-only; --remove keepassxc.org ... deletes those sites' listed documents
python -m imbroglio.cli offsite-documents

# Compare scoring schemes on stored findings (read-only, no LLM cost)
python -m imbroglio.cli calibrate --out runs/calibration.md

# How the score out of 100 spreads across analyzed sites: per rating, the
# most common values, what takes points off. Read-only, no LLM cost
python -m imbroglio.cli score-spread --rubric v0.2 --out runs/score-spread.md --csv runs/scores.csv

# Real quotes the evidence-word check turned away, samples to judge, and the
# evidence words that would let them in (with how often each word shows up in
# other questions' quotes). --csv lists every one with an on_topic column to
# fill in. Read-only, no LLM cost
python -m imbroglio.cli rejected-quotes --rubric v0.2 --out runs/rejected.md --csv runs/rejected.csv

# Move to a new rubric version cheaply: carry answers over and re-check their
# quotes (free), then ask the model again only where an answer has to change,
# keeping the new answers for those questions only. --dry-run first
python -m imbroglio.cli rebase-rubric --from v0.2 --to v0.3
python -m imbroglio.cli reanalyze --rubric v0.3 --from v0.2 --where trains_ai_on_user_data=yes,yes_with_opt_out --where opt_out_of_tracking=limited --dry-run

# Each site's own opt-out and settings pages (links.py), read off the
# homepage and policy pages. The worker does this on every analysis; this
# backfills sites stored before it existed. No model calls. --dry-run first.
python -m imbroglio.cli harvest-links --limit 50 --dry-run

# The big sites keep their choices inside account settings, where nothing
# links to them: pipeline/imbroglio/known_links.yaml lists those pages by
# hand, with the date each address was last checked, and they are served
# through the same `links` field (source "known").

# Standalone worker (what production runs)
python -m imbroglio.worker
```

## Tests

```bash
cd pipeline && pytest
```

Queue and API tests need the local Postgres from `docker compose up -d`; they
create and drop a throwaway database and skip themselves if Postgres isn't
running. CI runs the full suite on every push and pull request.

## Database changes

Never edit an old migration. Add a new one:

```bash
cd pipeline
alembic revision -m "add segments table"   # then write the SQL into UP / DOWN
alembic upgrade head
```

## Deploy

Two Railway services build from `pipeline/Dockerfile` and redeploy on every
push to `main`:

| Service | Start command | Notes |
| --- | --- | --- |
| `pipeline` (web) | default (`python demo/app.py`) | the API service: public URL behind basic auth, health check `/healthz`, `EMBEDDED_WORKER=0` |
| `worker` | `python -m imbroglio.worker` | no public URL; runs Chromium |

| Variable | Purpose |
| --- | --- |
| `DATABASE_URL` | Supabase **session pooler** connection string (both services) |
| `IMBROGLIO_PASSWORD` | Shared site password, 12+ characters (web) |
| `IMBROGLIO_USER` | Basic-auth username, default `imbroglio` (web) |
| `EMBEDDED_WORKER` | `1` runs worker threads inside the web process (local default); `0` in production |
| `WORKER_CONCURRENCY` | Worker threads per process (default 2) |
| `MAX_BROWSERS` | Headless browsers at once per process (default 2; production worker uses 1) |
| `REQUESTS_PER_HOUR` | Analysis requests allowed per client per hour (default 30) |
| `LOOKUPS_PER_HOUR` | Hash-prefix lookups allowed per client per hour (default 600) |
| `DAILY_REQUEST_CAP` | Analysis requests accepted per 24 hours, all clients (default 300) |
| `REQUESTS_PER_DAY` | Analysis requests one client may make per 24 hours (default 60; an IPv6 client counts as its /48 here, and as its /64 for the hourly limits) |
| `REPORTS_PER_HOUR`, `REPORTS_PER_DAY` | Problem reports allowed per client per hour (default 5) and in all per 24 hours (default 200) (web) |
| `NEGATIVE_TTL_DAYS` | How long "no policy found" is remembered before a new request crawls the site again (default 7) (web) |
| `SITE_REQUESTS_PER_DAY` | New analysis requests per registrable domain and its subdomains per 24 hours, all clients (default 10) (web) |
| `CLIENT_IP_HEADER` | Header the platform sets with the caller's real address, used for the per-client limit. Set to `x-real-ip` on Railway (web). Empty means the connection's address |
| `WEB_CLIENT_KEY` | Shared secret, 32+ random characters. Lets the website pass on each visitor's address so visitors get their own limit. Must match `IMBROGLIO_WEB_KEY` on Vercel (web) |
| `ANTHROPIC_API_KEY` | Turns on LLM analysis (worker) |
| `EXTRACTION_ENABLED` | `0` turns LLM analysis off even with a key (default `1`) (worker) |
| `EXTRACTION_MODEL` | Model that reads the documents, default `claude-sonnet-5` (worker) |
| `EXTRACTION_DAILY_BUDGET_USD` | LLM spend allowed per 24 hours, default 5 (worker) |
| `BACKLOG_BUDGET_SHARE` | Share of that budget the hourly pass may spend on stored documents still waiting for analysis and on changed ones, default 0.5 (worker) |
| `REREAD_CHANGED` | `0` stops the hourly pass from reading a rated document again when its new version lost a sentence the rating quotes (default `1`) (worker) |
| `SECOND_READING` | `0` stops the second model call that a re-read needs before it may change an answer whose text didn't change (default `1`) (worker, and CLI runs) |
| `JOB_TIME_LIMIT` | Seconds one request may run, crawl and analysis together, before it is marked failed (default 600) (worker) |
| `RECHECK_DAYS` | How often each stored document is fetched again to look for changes, in days (default 7; 30 for monthly; 0 turns it off). Detect-only, no model calls. Set the same value on both services: the worker schedules the rechecks, and the web service's health watch uses it to tell overdue documents from a quiet day |
| `RECHECK_BATCH` | Documents rechecked per hourly pass, one at a time (default 100) (worker) |
| `RUBRIC_VERSION` | Rubric used for new analyses and for the ratings shown. The code's default is still `v0.1`; production runs `v0.3`, which uses scorer s3. Set it on both services, and in your shell for CLI runs against production, or the ratings don't show |

Security: every route of the API service except `/healthz` requires the
password, `/v1/docs` included. The website holds the password on its server
(`IMBROGLIO_API_PASSWORD` on Vercel) and only passes the lookup and
request-status routes through to browsers; outbound fetches
refuse private, loopback and cloud-metadata addresses, including via redirects
and in-browser requests (`pipeline/imbroglio/netguard.py`); Chromium runs as a
non-root user in the worker only. The rate limit never trusts a caller's own
`X-Forwarded-For`, since anyone can type one. It only believes the header named
in `CLIENT_IP_HEADER` and visitor addresses sent with `WEB_CLIENT_KEY`.

## Known issues

- **Windows Smart App Control** can block lxml's DLLs, which breaks
  trafilatura. The pipeline falls back to a pure-Python extractor
  automatically, but its output differs slightly from the Linux containers, so
  don't load locally extracted documents into the production database.
- **Windows MAX_PATH:** the OPP-115 zip contains very long file names;
  `spike_b/prepare.py` extracts only the folders it needs to avoid this.
- **1 GB per Railway service:** headless Chromium needs headroom; keep
  `MAX_BROWSERS=1` on the worker unless its memory limit is raised.

## License

Copyright © 2026 Gage Gunn, Samantha Holton, Alex Kimoni, Jaiden Searle.
All rights reserved. You may read the code here, but not copy, modify or
redistribute it without our written permission. See [LICENSE](LICENSE).

Versions published before this change were released under the Apache License
2.0, and copies of those versions stay under it.

The fonts are under the SIL Open Font License 1.1. Data derived from the
ToS;DR API is licensed separately under CC BY-SA 3.0, per its source, and is
attributed where it is displayed or redistributed.
OPP-115 is used for research and teaching with citation (Wilson et al.,
ACL 2016) and is not redistributed in this repository.
