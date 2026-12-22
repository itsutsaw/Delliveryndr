# Dellivery NDR Rescue

An agent that messages customers after a failed delivery, in English, Hinglish, Hindi or Tamil. It fixes the slot, address or payment and saves the result in the TMS. The desk watches everything in an ops console and can take over.

**Live link:** not deployed yet.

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

**Eval result: 300 of 300.** The rules were tuned on these same conversations, which are templated, so expect less on real chats.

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
The ops console password is the `OPS_PASSWORD` set on the deployment.

## AI usage log
| Date | Tool | Used for |
|---|---|---|
| 22 Dec 2026 | Claude Code | Wrote the code, tests and docs so far, working from the brief and probes of the TMS sandbox |
