# Discovery note: Dellivery NDR Rescue

Sources: client brief, kick-off call, 2,000 NDR events, 300 sample conversations.

## Users
| User | Needs |
|---|---|
| Customer (COD buyer) | Fix a failed delivery in their own language, in a few messages |
| NDR desk (Fatima, 40 people) | See every conversation, take over, get only the cases that need a person |
| Ops head (Ritu) | Rescue numbers and cost per rescued shipment |
| TMS team (Karan) | No overload, no duplicate reschedules |
| Courier | A correct address and slot on the next run, once |
| Brand | Lower RTO, no promises made on its behalf |

## Process today
1. A delivery attempt fails and an NDR is raised in the TMS.
2. The desk works through a spreadsheet and phones customers.
3. About 35% are reached, usually after the courier has marked the parcel for return.
4. The parcel goes back. Each RTO costs the brand ₹150 to ₹200.

## What the data says
| NDR reason | Events | Share | First question we ask |
|---|---|---|---|
| Customer not reachable | 757 | 38% | Still want it? Which day and slot? |
| Address issue | 462 | 23% | House number, landmark, pincode |
| Future delivery requested | 270 | 14% | Which day and slot? |
| Customer refused | 266 | 13% | Still want it, or return? |
| COD not ready | 245 | 12% | Pay online, or cash on a new day? |

- 1,015 of the 2,000 events are already on attempt 2, so speed matters.
- 613 events have no preferred language. We guess from the city, then follow whatever the customer writes.
- In the samples, 11 of 55 address corrections first arrive with a 5-digit pincode.
- "STOP" is an opt-out. "Stop wasting my time" is anger. The two need different handling.

## Success metrics
| Metric | Today | Pilot target | How we measure it |
|---|---|---|---|
| RTO rate, pilot brands | 31% | below 24% in 4 weeks | RTO shipments / shipped |
| Re-attempt success | not given | above 70% | Delivered / re-attempts we booked |
| Median time to resolve | not given | under 2 hours | NDR received to outcome saved in TMS |
| Contacted within 30 min | not given | every NDR customer | First message time minus attempt time |
| Cost per rescued shipment | not given | under ₹10 | (Messages + AI + hosting) / rescued |

**Rescued** means the customer confirmed a fix (new slot, corrected address or online payment) and the TMS saved it. It does not mean delivered: that needs courier results, the first number to check in week 1.

## Scope
**In:** NDR polling, chat in English, Hinglish, Hindi and Tamil, new slot, address correction with pincode check, switch to prepaid, RTO confirmation, one reminder, opt-out, TMS write-back, timeline, ops console with takeover.

**Out:** real WhatsApp Business number (needs template approval), changes to the courier app, refunds or complaints, forward-delivery tracking, languages beyond the four above.

## Decisions
| Question | Decision | Why |
|---|---|---|
| Rules or LLM? | Rules decide; any LLM only helps read unclear text, with PII masked | Free, testable, and it cannot invent a promise |
| When do we write? | Only after the customer confirms a read-back | Wrong bookings penalise couriers |
| Change after booking? | Goes to the desk | A second booking is the failure Karan described |
| "I never ordered this" | Ask once, then mark RTO if they insist | Ritu: "Don't fight" |
| No reply | One reminder, then the desk | Ritu: "We don't spam" |

## Risks
| Risk | Mitigation |
|---|---|
| TMS saves a write but the response is lost | Same Idempotency-Key on every retry of that write |
| 30 requests per minute | One shared limiter; customer writes go ahead of polling |
| Webhook drops events | Polling is the source of truth |
| Message misread | Read-back before every write; three misses go to the desk |
| Personal data reaches a third party | Masking before any log line or AI call |
| Samples are templated, so eval scores flatter us | Extra hand-written edge cases; review real chats weekly |

## Open questions for Dellivery
1. What hours count as morning, afternoon and evening, and what is the same-day cutoff?
2. Should a corrected address be re-attempted automatically if the customer gives no slot?
3. Who pays for the messages: Dellivery or the brand?
