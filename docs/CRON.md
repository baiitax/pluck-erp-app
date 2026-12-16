# Database keep-alive — schedule and rationale

Neon suspends an idle compute after roughly **5 minutes**. The first query after a
suspend pays the resume cost (occasionally more than a client timeout), which is
why the app now also retries transient connection failures. Retrying is the safety
net; a warm compute is the cure.

| Layer | Cadence | Endpoint | Purpose |
|---|---|---|---|
| GitHub Actions (`.github/workflows/db-keepalive.yml`) | **every 5 min** | `GET /api/cron/warm` | Keeps the compute resident — one `SELECT 1`, two fields of JSON |
| Vercel cron (`vercel.json`) | **daily 03:00 UTC** | `GET /api/cron/keepalive` | Proof of life + schema/ledger reachability, logged in Vercel |
| Uptime monitor (optional) | every 4 min | `GET /api/health/db` | Same warm effect with alerting; use if Actions drift |
| Manual | — | `npm run db:keepalive` | Local/CI gate, exits non-zero when the ledger is unreachable |

## Why not only Vercel crons
The Hobby plan allows **one run per day** per job (max two jobs). That is nowhere
near the suspend window, so Vercel alone cannot keep the database warm. GitHub
Actions minimum granularity is 5 minutes, which is why the warm-up lives there and
Vercel keeps the daily deep check.

## Cost and safety
* `/api/cron/warm` issues a single `SELECT 1` and returns `{ ok, latencyMs }` — no
  table names, no counts, nothing that could leak ledger shape.
* `/api/cron/keepalive` returns detail only to a caller presenting `CRON_SECRET`
  (Vercel's own scheduler gets the minimal payload).
* Neither endpoint writes. Neon compute-hours are the only cost, and a warm
  compute idles at a fraction of an active one.

## If the database must never sleep
Set Neon **Suspend after** to a longer window (or disable scale-to-zero on a paid
plan). The crons above then become pure monitoring rather than warming.
