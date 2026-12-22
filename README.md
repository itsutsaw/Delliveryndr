# Dellivery NDR Rescue

An agent that messages customers after a failed delivery, in English, Hinglish, Hindi or Tamil. It fixes the slot, address or payment and saves the result in the TMS. The desk watches everything in an ops console and can take over.

**Live link:** https://dellivery-ndr-rescue-o1hu.onrender.com

[Discovery note](docs/discovery.md) · [Architecture](ARCHITECTURE.md)

## Run it
Needs Node 22.18 or newer. Without `DATABASE_URL` it uses an in-memory database.

```bash
npm ci
```

```bash
cp .env.example .env
```

Set `TMS_API_KEY` and `OPS_PASSWORD` in `.env`, then:

```bash
npm run dev
```

Open http://localhost:3000 and log in with `OPS_PASSWORD`. **Create test NDR** starts a conversation, and **Open customer chat** lets you answer as the customer.

## Checks
| Command | What it does |
|---|---|
| `npm test` | Engine, TMS failure and HTTP tests |
| `npm run eval` | Replays the 300 pilot conversations |
| `npm run typecheck` | Type check |

Set `TEST_DATABASE_URL` to run the tests on a real Postgres. Use an empty database.

| Test set | Correct on first try | After fixes |
|---|---|---|
| 300 pilot conversations | Rules were tuned on these | 300 of 300 |
| 162 hand-written messy conversations | 135 (83%) | 162 |

The messy set (`test/messy.test.ts`) has typos, mixed languages, changes of mind and abuse. It was written in three batches, each scored before any fix, so **83% is the honest estimate for messages like these that the rules have not seen**. Most misses led to a repeated question or the desk, because nothing is saved without a confirmation.

## Deploy for free
The app runs on a Render free web service and the data lives in a Supabase free project.

1. **Supabase:** create a project. Under **Connect**, copy the **Session pooler** connection string and put your database password in it. In the database settings, download the SSL certificate.
2. **TMS key:** create one and keep it private:
   ```bash
   curl -X POST https://d2fx6o52qv8n2b.cloudfront.net/v1/sandbox/tenants -H 'content-type: application/json' -d '{"name":"ndr-rescue"}'
   ```
3. **Render:** choose **New > Blueprint** and select this repository. Enter:

   | Variable | Value |
   |---|---|
   | `DATABASE_URL` | The Session pooler string |
   | `DATABASE_CA` | The full text of the certificate file |
   | `TMS_API_KEY` | The key from step 2 |
   | `OPS_PASSWORD` | A password for the ops console |
4. **Keep it awake:** have an uptime monitor open `https://<your-app>/healthz` every 5 minutes. A free Render service sleeps after 15 minutes without traffic.

Run exactly one instance, and no other free service in the same Render workspace: the 750 free hours are shared.

## Feature status
| Item | Status |
|---|---|
| M1 Discovery note | Done |
| M2 TMS client | Done: retries, backoff, rate limit, pagination, idempotent writes |
| M3 Conversation agent | Done |
| M4 Write-back and timeline | Done |
| M5 Ops console | Done |
| M6 Safety | Done. No LLM is used; logs are masked |
| G1 Eval and cost per rescue | Done. Message price is an assumption (`MESSAGE_COST_INR`); hosting is not included |
| G2 Config per brand | Not built |
| Bonus: pincode check, Tamil and Hindi script | Done |
| Bonus: voice call | Not built |

## Test login
Open the [ops console](https://dellivery-ndr-rescue-o1hu.onrender.com) and log in with the password `ndr`. It is public on purpose: all customers here are sandbox data.

1. Click **Create test NDR** to start a conversation.
2. Click **Open customer chat** to answer as the customer. This page needs no login.
3. Click **Take over** to reply or book as the desk.

The test hooks under `/api/eval` need no login either.

## AI usage log
| Date | Tool | Used for |
|---|---|---|
| 22 Dec 2026 | Claude Code | Wrote the code, tests and docs so far, working from the brief and probes of the TMS sandbox |
