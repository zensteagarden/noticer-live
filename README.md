# Noticer Live

Two public verification feeds, verified by the Noticer gateway (`POST /v1/verify`), stored in Supabase, shown on one Next.js page.

- **API Scoreboard** (every 6 hours): 5 deterministic probes. Each raw response is sent to Noticer with its `ruleSetId` and `strictMode: true`. The stored PASS/FAIL is Noticer's verdict. A FAIL posts an alert.
- **Quiet Edits** (daily): 10 pricing pages are fetched, cleaned and hashed. When a hash changes, the before/after text goes to Noticer. If Noticer confirms the change is substantive, an event and a draft post are stored and posted.

Nothing self-certifies. No receipt from the gateway means nothing is recorded.

## How it talks to Noticer

Each worker sends its evidence and a rule set to the private Noticer verification service. Only a verdict and a signed receipt come back. The service's code and rules of judgement are not in this repository. If no receipt comes back, nothing is recorded. Receipts are stored in Supabase and served at `/receipts/<id>`.

## Layout

```
app/page.tsx                 the single page (two tabs, server-rendered)
lib/data.ts                  read-only Supabase queries (anon key)
lib/site.ts                  CTA link, currently [INSERT_LINK]
supabase/migrations/001_init.sql
workers/scoreboard.ts        worker 1
workers/quiet-edits.ts       worker 2
workers/lib/                 gateway client, schema rules, HTML cleaning, DB, alerts
.github/workflows/           scheduled jobs (scoreboard every 6 hours, quiet edits daily)
```

## Setup

1. **Supabase:** run the files in `supabase/migrations/` in order in the SQL editor (or `supabase db push`).
2. **GitHub Actions secrets** (Settings > Secrets and variables > Actions):
   `SUPABASE_SERVICE_ROLE_KEY`, `GATEWAY_REPO_TOKEN` (`SUPABASE_URL` has a default in the workflows) (fine-grained token, read-only Contents on the gateway repo).
   Optional: `ALERT_WEBHOOK_URL`, `CAUSAL_RECEIPT_SIGNING_KEY` (signs receipts).
   Optional for probe 1: secret `LLM_API_KEY`, variables `LLM_API_BASE_URL`, `LLM_MODEL`. Without them probe 1 is skipped.
3. **Vercel env vars:** `SUPABASE_URL`, `SUPABASE_ANON_KEY`. Never put the service role key in Vercel.
4. Replace `[INSERT_LINK]` in `lib/site.ts`.

## Local commands

```sh
npm install
npm run dev
npm run build
npm run dry:scoreboard      # 1 probe, no DB writes, no alerts
npm run dry:quiet-edits     # 1 URL with a simulated prior snapshot, no DB writes
```

Useful flags (both workers): `--dry-run`, `--only=<id>`, `--save-payload=<dir>` (writes the exact `solution.py` and `test_solution.py` the gateway would run, so you can check them with `python -m pytest`). Quiet edits also has `--simulate-change` and `--html-file=<path>` for offline tests.

## Noticer Watch

The product pages live beside the public feeds:

- `/` home page with the "paste your address" form and the public feeds
- `/watch` no-account trial: discovers checks for the address and runs them
- `/app` the signed-in dashboard, `/login`, `/pricing`
- `/api/watch/*`, `/api/auth/signup`, `/api/billing/*`, `/api/polar/webhook`, `/api/cron/run`

How a check works: the website fetches the customer's page safely (`lib/watch/safe-fetch.ts`),
writes down what it saw as evidence, and sends that with a rule set to the private verification
service. Only the verdict and a signed receipt come back. The verification service itself is not
in this repository.

Data lives in a separate Supabase project. Tables are in a schema the public API does not expose;
the site reaches them only through secret-guarded functions (`supabase/watch/001_watch.sql`).
Settings are listed in `.env.example`.
