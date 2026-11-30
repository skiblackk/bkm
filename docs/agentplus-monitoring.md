# BKM → AgentPlus monitoring

BKM is the system being watched. AgentPlus is where the team reads notifications.
When something in BKM goes wrong, BKM detects it, signs an alert, and posts it to
AgentPlus; AgentPlus writes it into the workspace notification inbox, so it appears
in the bell in the AgentPlus shell within a minute. Nobody has to learn a second app.

```
BKM (/api/monitor sweep)  ──signed POST──▶  AgentPlus (/api/bkm/alerts)
lib/bkm-monitor.ts                         server/bkmAlerts.ts
      │                                            │
      └─ agentplus_alert_log (delivery record)      └─ businessNotifications → bell
```

## What BKM watches

| Check | Fails when | Severity |
| --- | --- | --- |
| `database` | the database cannot be read, or answers slower than 5 s | critical |
| `approvals` | access/leave requests have waited 48 h or more | warning |
| `quotations_expired` | a Sent/Viewed quotation is past its valid-until date | warning |
| `invoices_overdue` | an Issued/Partly-paid invoice is past its due date | warning |
| `open_sessions` | someone is still signed in from more than 16 h ago | info (recorded, not sent) |
| `attendance_scheduler` | on a weekday, the attendance sweep has not run for 2 h | warning |
| `notifications_unread` | 25+ notifications unread for more than 3 days | info (recorded, not sent) |

Only **state changes** are sent: one alert when a check starts failing, one
"recovered" note when it passes again. A fault that lasts all afternoon rings once.

## When the sweep runs

1. **On use** — every signed-in page view refreshes `/api/auth/session`; at most one
   sweep runs every fifteen minutes per warm server instance. This is enough for a
   normal working day with no extra setup.
2. **On schedule** — `pg_cron` job `bkm-agentplus-monitor` (migration 023) posts to
   `POST /api/monitor` every fifteen minutes, all week, with
   `x-bkm-cron: $BKM_MONITOR_CRON_SECRET`, so quiet hours are covered too. The
   secret is generated in the database; read it with
   `select public.bkm_monitor_cron_secret();` and set it on the `bkm` project.
   Without that variable the cron call gets a 401 and nothing else happens.

## Endpoints

| Route | Who | Does |
| --- | --- | --- |
| `POST /api/monitor` | cron secret or admin | runs every check and sends what changed |
| `GET /api/monitor` | admin (audit-log access) | current health, read-only |
| `GET /api/monitor/status` | anyone | proves the bridge: configured? AgentPlus accepts the key? what was delivered? |
| `POST /api/bridge` | signed-in staff with message access | relays one specific fact immediately |

## The wire format

```http
POST https://agentplusmanagement.vercel.app/api/bkm/alerts
content-type: application/json
x-bkm-signature: hex(sha256(`${BKM_ALERT_SECRET}:${rawBody}`))

{
  "source": "bkm",
  "event": "bkm_check_failed:invoices_overdue",
  "severity": "warning",
  "title": "BKM issue: Overdue invoices",
  "message": "4 invoices overdue with KES 182,000 still open.",
  "fingerprint": "invoices_overdue:failing",
  "occurredAt": "2026-11-04T09:12:15.002Z",
  "details": { "check": "invoices_overdue", "state": "failing" }
}
```

Responses: `201` stored · `202` already seen (fingerprint within 10 minutes) ·
`401` bad signature · `503` AgentPlus has no secret or no database.

The read-back for the connection test:

```http
GET https://agentplusmanagement.vercel.app/api/bkm/alerts
x-bkm-status: hex(sha256("status:" + BKM_ALERT_SECRET))
```

## Configuration

Both Vercel projects need the **same** `BKM_ALERT_SECRET`:

| Project | Variable | Value |
| --- | --- | --- |
| `bkm` | `BKM_ALERT_SECRET` | shared secret (sensitive) |
| `bkm` | `AGENTPLUS_ALERT_URL` | `https://agentplusmanagement.vercel.app/api/bkm/alerts` |
| `bkm` | `BKM_PUBLIC_URL` | `https://bkm-livid.vercel.app` (the link on the notification) |
| `bkm` | `BKM_MONITOR_CRON_SECRET` | optional, for the scheduled sweep |
| `agentplusmanagement` | `BKM_ALERT_SECRET` | same secret |
| `agentplusmanagement` | `BKM_PUBLIC_URL` | optional, same public URL |

Rotating the secret means changing it in both projects and redeploying both; nothing
else needs to change.

## Proving it works

1. Open `https://bkm-livid.vercel.app/api/monitor/status` while signed in. It reports
   `configured: true`, `agentplus.accepted: true`, and the last deliveries.
2. Sign in to AgentPlus and open the bell: a `BKM issue: …` entry links back to BKM.
3. To send one on purpose, sign in to BKM and post to `/api/bridge` with
   `{ "event": "test", "severity": "info", "title": "BKM test alert" }`.

## Notes

- `agentplus_alert_log` and `agentplus_alert_state` are readable by the service role
  only; a signed-in browser session cannot read them.
- The alert receiver keeps the raw request bytes and verifies the signature over them,
  so a captured header cannot be replayed against different content.
- AgentPlus de-duplicates by fingerprint for ten minutes and keeps an in-flight guard,
  so two retries of the same alert cannot produce two bells.
