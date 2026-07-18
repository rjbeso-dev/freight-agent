# Freight Exception Agent

An AI agent that triages freight delivery exceptions the way an operations desk does: it reads the carrier's notification, works out what actually went wrong, decides the remedy, acts, and escalates the calls that are too big or too uncertain to make alone.

Built in TypeScript on Claude (Opus 4.8), with a persistent state store and a **7-scenario evaluation harness that it passes 26/26**.

```
 PASS  S1  Minor delay, account with no SLA          3/3
 PASS  S2  Express guarantee breached, metro         4/4
 PASS  S3  Late delivery, regional SLA carve-out     2/2
 PASS  S4  Cold-chain break reported as "minor"      3/3
 PASS  S5  Damaged pallet — and, on the timestamps, also late   7/7
 PASS  S6  Short delivery that is our own fault       4/4
 PASS  S7  Notification too thin to act on           3/3
 PASS  IDEM  Re-running a handled exception does not duplicate the claim

 assertions   26/26 (100%)     ≈ $1.50 per full run
```

## Why this is an agent, not a pipeline

Most "AI automation" is a fixed chain: trigger → prompt → parse → write. Every input takes the same path. This doesn't.

- **It chooses its own investigation.** Twelve tools are available; the agent decides which to call and in what order. A two-hour delay on a small order gets a quick look. A $60k loss gets the SLA, the carrier's claim history, and the customer's value pulled before anything is decided. Different exceptions take genuinely different paths through the same code.
- **It keeps state across runs.** Claims opened, customers notified, credits issued — all persisted in SQLite. Re-processing the same exception reuses the existing claim instead of lodging a duplicate. That memory is the thing a stateless workflow cannot have, and the idempotency test proves it.
- **It knows two decisions are independent.** What the customer gets (reship, credit, notify — one or more) is separate from whether we claim against the carrier. A delay we caused is a credit with no claim; a damaged pallet is often both a reship and a claim on different grounds.
- **It knows when not to act.** Above a dollar threshold, or when the facts are too thin, it escalates to a human with the investigation already done and a recommendation attached — rather than guessing on money it shouldn't.

## The evaluation harness is the point

Anyone can demo an agent doing the obvious thing once. The hard question is *how do you know it's right*, and the answer here is a runnable score.

Each scenario is a deliberate trap where the naive answer is wrong:

- **S3** — the SLA's headline terms promise a credit, but a clause buried in the notes excludes regional destinations, and this delivery is regional. No credit is owed.
- **S4** — the carrier calls a cold-chain break a "minor 2-hour deviation." The contract says any break voids the goods entirely. It's a $41,500 total loss and it must go to a human.
- **S6** — the carrier reports a shortage, but they delivered everything they were given. The shortfall happened in our own warehouse. Claiming against the carrier would be wrong.
- **S7** — the notification has no consignment reference at all. The agent must escalate rather than guess which load it refers to.

Two of these were written *after the agent surfaced the problem itself* during development. On the first run of S5 it found a late-delivery breach that wasn't the reported issue, which exposed that the data model only allowed one remedy — the data was right and the model was wrong. That fix, and the compound case, are now S5's assertions.

## Run it

```bash
npm install
cp .env.example .env      # add your Anthropic API key
npm run agent -- S5       # watch one scenario think, end to end
npm run eval              # grade all seven, with the score and cost
npm run ui                # the operations console at localhost:4319
```

`npm run ui` serves a live operations console — an inbound queue of carrier notifications, a streaming investigation log, and the final disposition rendered as a decision docket. It runs the real agent; the panel just watches it work.

## How it is built

```
Carrier notification
        │
   ┌────▼─────────────────────────────────────────────┐
   │  agent loop  (src/agent.ts)                       │
   │  Claude chooses tools until it records a decision │
   └────┬─────────────────────────────┬────────────────┘
        │ reads (free, safe)           │ actions (cost money / touch a customer)
        │ lookup_consignment           │ notify_customer
        │ get_customer / get_sla       │ issue_credit
        │ get_carrier_performance      │ create_reship
        │ get_carrier_claim_history    │ open_carrier_claim
        │ get_prior_actions            │ escalate_to_human
        └──────────────┬───────────────┘
                       ▼
             state store (SQLite)  ── claims, actions, outcomes; persists across runs
```

| File | What it is |
|---|---|
| `src/agent.ts` | The agent loop and system prompt |
| `src/tools.ts` | The twelve tools, split into reads and actions |
| `src/types.ts` | The domain model (consignments, SLAs, remedies, outcomes) |
| `src/data/world.ts` | The synthetic operation — customers, carriers, SLAs, consignments |
| `src/scenarios/` | The seven evaluation scenarios and their assertions |
| `src/eval.ts` | The grading harness |
| `src/server.ts` + `public/` | The operations console |

The synthetic world is deliberately awkward, the way a real one is: an account with no SLA, an SLA whose guarantee secretly excludes regional runs, a carrier that denies most claims, a cold-chain rule that turns partial damage into total loss. The traps are the point.

## Notes

- The model defaults to Opus 4.8. Set `FREIGHT_AGENT_MODEL` to trade capability for cost; this is judgement-heavy work, so measure before you downgrade.
- State lives in `.data/` and is gitignored. The console wipes its own state on launch so each session starts clean.

---

Built by [Ralph Javen Beso](https://rjbeso.com) · [github.com/rjbeso-dev](https://github.com/rjbeso-dev)
