# Noticer Check (free public claim checker)

Screenshot or text in, one button, PROVED / DISPROVED / INCONCLUSIVE out. Lives at `/check` in this
app. It can get its own host later: set `CHECKER_HOST` (for example `check.noticer.io`) and that
host's home page serves the checker.

## Layers

| Layer | Where | Notes |
| --- | --- | --- |
| Public pages | `app/check/*`, `components/check/*` | Upload, paste, drag and drop, photo library, progress, result, share page, privacy page. |
| Public API | `app/api/check/*` | Validation, bot guard, file checks by content, owner tokens, share/delete, admin endpoints. |
| Pipeline | `lib/checker/pipeline.ts` | Read claim, gather sources, compare, seal. Every failure ends INCONCLUSIVE. |
| Integrity rules | `lib/checker/rules.ts` | Public on purpose: verbatim quotes from fetched sources only. |
| Private engine | DB setting `checker_engine` + the Noticer kernel | Prompts and the Python judgement test are not in this repository. The kernel re-derives the verdict and signs the receipt. |
| Database | Watch Supabase project, `supabase/watch/007_checker.sql` | Private schema, secret-guarded functions, daily counters, audit log, retention job. |
| AI | Vercel AI Gateway (OIDC on Vercel, no stored key) | Default model `google/gemini-2.5-flash-lite`, about $0.0005 per check. Free monthly credit. |

## Decisions (reversible)

- Same Next.js app and Watch database as the rest of Noticer, no new services or bills.
- Screenshots are never stored. They are shrunk and re-encoded in the browser (removes EXIF and
  location), read once in server memory, then dropped. Retries happen inside the run only; an
  interrupted run is closed as INCONCLUSIVE after 4 minutes.
- Background work uses `after()` in the same request, not a queue (no new service, no stored image).
- Evidence: pages named by the claim (safe fetch, private networks refused) and Wikipedia (free API).
  Paid web search is not used.
- A decisive verdict needs a quote found word for word in a fetched source and about the claim's
  subject. The kernel re-checks this from the raw evidence; disagreement or no kernel = INCONCLUSIVE.
- Results are private until the owner shares them. Shared pages never show the screenshot or note.
- Limits live in `private.checker_config` and change from `/check/admin` without a code change.

## Environment

Already set on Vercel for the Watch site: `NEXT_PUBLIC_WATCH_SUPABASE_URL`, `NEXT_PUBLIC_WATCH_SUPABASE_KEY`,
`WATCH_SERVER_SECRET`. Optional: `AI_GATEWAY_API_KEY` (only off Vercel), `CHECKER_DISABLED=1`
(hard off switch), `CHECKER_ALERT_WEBHOOK` (Slack-style webhook for budget warnings), `CHECKER_HOST`.

## Admin

`/check/admin` (not linked, not indexed). The admin key is stored only as a SHA-256 hash in
`private.secrets` (name `checker-admin`). Pause, resume, limits, budgets, failed jobs, usage by day.

## Tests

- `npm run test:checker` runs the rules and the whole pipeline with fake services. Set
  `CHECKER_KERNEL_TEST` to the private judgement test to also run every case through it.
- `BASE=http://localhost:3100 node tests/checker/ui.e2e.mjs` runs browser acceptance tests against
  a running server (mocked verification service for UI flows; real server for security checks).
