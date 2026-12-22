# Architecture

```mermaid
flowchart LR
  TMS[(TMS sandbox)] -- "poll, webhook hint" --> S[Orchestrator<br/>src/service.ts]
  S <--> E[Conversation engine<br/>src/core]
  S <--> DB[(Postgres)]
  S -- "outbox + Idempotency-Key" --> C[TMS client<br/>src/tms/client.ts]
  C --> TMS
  Chat[Customer chat] <--> H[HTTP server<br/>src/server.ts]
  Ops[Ops console] <--> H
  Tests[Eval hooks] <--> H
  H <--> S
```

One Node process and one Postgres database. TypeScript runs directly on Node 22, with no build step.

## How a message is handled
1. The message is stored, under a lock for that conversation.
2. `nlu.ts` reads language, intent, day, slot and address with rules.
3. `agent.ts` updates the draft and asks for what is missing, or reads everything back.
4. On "yes", each write goes into the `writes` table, then to the TMS.
5. The customer hears "booked" only after the TMS accepted it.

## Data model
| Table | Holds |
|---|---|
| `conversations` | Shipment snapshot, engine state, status, outcome. Unique per NDR |
| `events` | Append-only timeline: messages, TMS results, desk actions |
| `writes` | Outbox of TMS writes with their idempotency keys |
| `opt_outs` | Phone numbers that must not be messaged |
| `accounts` | Our TMS key, and one per eval key |

## No double bookings
- **Lost response:** every retry of a write sends the same key, so the TMS replays its first answer.
- **Key contents:** the sandbox returns the *old* booking if a key is reused with a different body, with status 200. The key is therefore a hash of the NDR, the write's content and a revision number.
- **Crash mid-write:** the pending row is sent again with the same key.
- **Two messages at once:** the per-conversation lock runs them in order.
- **Change after booking:** the agent hands over to the desk. The TMS itself would accept a second booking.

## Rate limit
Each key has one limiter: 28 requests per rolling minute, 10 of them reserved for customers so that polling cannot delay a reply. A 429 pauses the whole key for `Retry-After`.

## Trade-offs
| Choice | Gain | Cost |
|---|---|---|
| Rules instead of an LLM | Free, instant, testable, no data leaves, cannot invent a promise | Unusual phrasing is asked again, then goes to the desk |
| Fixed reply templates | Safe wording in four languages | Less natural |
| In-process lock and limiter | Simple | Must run as exactly one instance |
| Console polls every 4 seconds | Simple, survives restarts | Slight delay |

## Known limits
- The city is derived from the pincode only for the ten pilot cities.
- "Rescued" means the fix is saved in the TMS, not that the parcel was delivered.
- There are no quiet hours: a night-time NDR is messaged at night.
- The TMS webhook is unsigned, so its body is only a hint and the event is re-read from the TMS.
- Eval keys are stored in the database so that conversations survive a restart.
