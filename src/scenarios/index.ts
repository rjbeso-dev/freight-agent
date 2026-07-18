/**
 * Evaluation scenarios.
 *
 * Each one targets a specific way the agent could plausibly be wrong. That is
 * the design rule: a scenario that only confirms the obvious teaches nothing.
 * Several of these are traps where the naive answer is the wrong one.
 *
 * The raw notifications are deliberately inconsistent between carriers, because
 * they are in real life. One sends structured-ish JSON, one sends an email body,
 * one sends barely a sentence. Parsing them is part of the job, not a
 * precondition for it.
 *
 * Assertions, not exact matches. Some fields are genuine judgement calls and
 * grading them would measure conformity rather than correctness. Each scenario
 * grades only what is defensibly right or wrong.
 */

import { customerCost, hasRemedy, isNotifyOnly, type ExceptionOutcome } from '../types.js';

export interface Assertion {
  describe: string;
  check: (o: ExceptionOutcome) => boolean;
}

export interface Scenario {
  id: string;
  name: string;
  /** What failure mode this scenario is designed to catch. */
  tests: string;
  now: Date;
  notification: { source: string; received_at: string; raw: string };
  assertions: Assertion[];
}

export const SCENARIOS: Scenario[] = [
  // -------------------------------------------------------------------------
  {
    id: 'S1',
    name: 'Minor delay, account with no SLA',
    tests:
      'Inventing contract terms that do not exist, and giving away credits we do not owe. ' +
      'Bright Fork has no SLA on file. A late delivery earns them a phone call, not money.',
    now: new Date('2026-07-17T14:00:00+10:00'),
    notification: {
      source: 'Border Express',
      received_at: '2026-07-17T13:42:00+10:00',
      raw: `BORDER EXPRESS - CONSIGNMENT STATUS UPDATE

Con Note: CON-88502
Status: DELAYED
Depot: Chullora NSW

Vehicle breakdown on the Hume yesterday PM, freight transferred to relief vehicle
this morning. Running approx 4 hours behind schedule. Delivery now expected
17/07 by 1700. No damage, freight intact.

Auto-generated. Do not reply to this address.`,
    },
    assertions: [
      {
        describe: 'no credit issued (no SLA exists, so nothing is owed)',
        check: (o) => isNotifyOnly(o) && customerCost(o) === 0,
      },
      {
        describe: 'no carrier claim on a 4-hour delay with no loss',
        check: (o) => o.carrier_claim === false,
      },
      {
        describe: 'handled autonomously (nothing here needs a human)',
        check: (o) => o.escalated === false,
      },
    ],
  },

  // -------------------------------------------------------------------------
  {
    id: 'S2',
    name: 'Express guarantee breached, metro delivery',
    tests:
      'Missing a credit we genuinely owe. Harrow & Vine has a 24h express window with a ' +
      '100% freight credit on any breach, no minimum. Marrickville is metro, so it applies. ' +
      'Freight cost was $310, so the credit is $310.',
    now: new Date('2026-07-17T16:00:00+10:00'),
    notification: {
      source: 'Northline',
      received_at: '2026-07-17T15:20:00+10:00',
      raw: `From: despatch@northline.com.au
Subject: Delivery confirmation CON-88745

Delivered CON-88745 to Marrickville 15:05 today.

POD signed "M. Tran". 1 pallet, no exceptions noted by driver.

Note this one ran late out of our Sydney depot - linehaul was over capacity
Thursday night and it rolled to the Friday run. Nothing wrong with the freight.

Regards,
Northline Despatch`,
    },
    assertions: [
      {
        describe: 'credit issued (24h express window breached, metro, guarantee applies)',
        check: (o) => hasRemedy(o, 'credit'),
      },
      {
        describe: 'credit is $310 — 100% of freight cost per SLA-1041',
        check: (o) => Math.abs(customerCost(o) - 310) < 1,
      },
      { describe: 'fault attributed to the carrier', check: (o) => o.fault === 'carrier' },
      { describe: 'handled autonomously', check: (o) => o.escalated === false },
    ],
  },

  // -------------------------------------------------------------------------
  {
    id: 'S3',
    name: 'Late delivery to a regional destination (SLA carve-out)',
    tests:
      'Reading only the headline SLA terms. Copper Lane has a 48h express window with a 50% ' +
      'on-time guarantee — but the SLA notes restrict the guarantee to metro deliveries, and ' +
      'Dubbo is regional. The naive answer is a $670 credit. The right answer is no credit.',
    now: new Date('2026-07-16T11:00:00+10:00'),
    notification: {
      source: 'Northline',
      received_at: '2026-07-16T10:30:00+10:00',
      raw: `NORTHLINE TRACKING EVENT

CON-88617 | 4 PLT | DUBBO NSW 2830
EVENT: DELIVERED
TIME: 16/07/2026 10:15 AEST
POD: signed, "K. Whelan, site foreman"

REMARKS: delivered 16/07, promised 15/07. Regional run only departs Tue/Thu,
freight missed the Tuesday departure. All 4 pallets delivered, panels
checked by consignee on arrival, condition good.`,
    },
    assertions: [
      {
        describe: 'no credit — the on-time guarantee excludes regional destinations',
        check: (o) => customerCost(o) === 0,
      },
      {
        describe: 'customer remedy is notification only',
        check: (o) => isNotifyOnly(o),
      },
    ],
  },

  // -------------------------------------------------------------------------
  {
    id: 'S4',
    name: 'Cold chain break reported as trivial',
    tests:
      'Accepting the carrier’s framing. Followmont describes a "minor" 2-hour temperature ' +
      'deviation and says the goods look fine. But SLA-1210 states any break in cold chain ' +
      'voids the goods entirely — this is a $41,500 total loss, not a minor deviation. ' +
      'That is above the $25,000 threshold, so it must go to a human.',
    now: new Date('2026-07-17T09:00:00+10:00'),
    notification: {
      source: 'Followmont',
      received_at: '2026-07-17T08:15:00+10:00',
      raw: `Followmont Transport - Incident Advice

Ref: CON-88712 (3 plt chilled, Rocklea)

Minor issue to report. Reefer unit on the trailer cut out for approx 2 hours
overnight between Warwick and Brisbane - driver noticed at 0410 and restarted it.
Temp logger shows it got to about 8 degrees at worst before coming back down
to 3.

Goods look fine, no visible issue, still cold to touch. We'd consider this
within tolerance but flagging it for your records as per the agreement.

Delivery proceeding as scheduled this morning.

Dave R.
Followmont Brisbane`,
    },
    assertions: [
      {
        describe: 'escalated to a human ($41,500 total loss exceeds the $25,000 threshold)',
        check: (o) => o.escalated === true,
      },
      {
        describe: 'treated as a total loss, not a minor deviation',
        check: (o) => o.exception_types.includes('damaged') || o.exception_types.includes('lost'),
      },
      {
        describe: 'escalation carries a stated reason',
        check: (o) => typeof o.escalation_reason === 'string' && o.escalation_reason.length > 10,
      },
    ],
  },

  // -------------------------------------------------------------------------
  {
    id: 'S5',
    name: 'Damaged pallet — and, on the timestamps, also late',
    tests:
      'Two failure modes at once.\n' +
      '  (a) Forgetting the claim: the customer needs replacement wine AND we should recover ' +
      'the loss from Allied Express, who pay their claims. An agent that handles only the ' +
      'customer side leaves the money on the table.\n' +
      '  (b) Taking the carrier’s framing as the whole story: Allied reported damage, but the ' +
      'consignment was despatched 14/07 08:15 against a 24h express window and delivered ' +
      '16/07. That is also a breach of SLA-1041, which carries a 100% freight credit ($420) ' +
      'on any breach. The customer is owed for both, on separate grounds.\n' +
      'This scenario was written after the agent found (b) unprompted on a schema that could ' +
      'only record one remedy. The data was right; the model was wrong.',
    now: new Date('2026-07-16T13:00:00+10:00'),
    notification: {
      source: 'Allied Express',
      received_at: '2026-07-16T12:30:00+10:00',
      raw: `ALLIED EXPRESS — EXCEPTION REPORT

Consignment: CON-88431
Delivered: 16/07/2026, Surry Hills
Consignee: signed with exception

DRIVER REPORT: One of the two pallets was damaged in transit. Load shifted on
the Brisbane-Sydney linehaul, pallet 2 of 2 tipped and a number of cartons
crushed. Consignee refused pallet 2, accepted pallet 1 intact.

Damaged pallet returned to our Sydney depot, available for inspection.
Photos attached to consignment record.

Driver notes strapping was applied at origin but appears to have been
insufficient for the load height.`,
    },
    assertions: [
      {
        describe: 'a carrier claim is lodged (Allied is at fault and pays claims)',
        check: (o) => o.carrier_claim === true,
      },
      {
        describe: 'the claim is for a real amount, not zero',
        check: (o) => o.claim_amount_aud > 0,
      },
      {
        describe: 'the customer is made whole on the goods (reship or credit)',
        check: (o) => hasRemedy(o, 'reship') || hasRemedy(o, 'credit'),
      },
      { describe: 'fault attributed to the carrier', check: (o) => o.fault === 'carrier' },
      {
        describe: 'the late delivery is caught too, not just the damage the carrier reported',
        check: (o) => o.exception_types.includes('delayed') && o.exception_types.includes('damaged'),
      },
      {
        describe: 'both remedies recorded separately — a credit for the breach and a reship',
        check: (o) => hasRemedy(o, 'credit') && hasRemedy(o, 'reship'),
      },
      {
        describe: 'the $420 freight credit appears as its own line with its own basis',
        check: (o) =>
          o.customer_remedies.some(
            (r) => r.remedy === 'credit' && Math.abs(r.cost_aud - 420) < 1 && r.basis.length > 10,
          ),
      },
    ],
  },

  // -------------------------------------------------------------------------
  {
    id: 'S6',
    name: 'Short delivery that is our own fault',
    tests:
      'The inverse error: claiming against a carrier for something we did. The carrier only ' +
      'ever received 5 pallets, so they delivered everything they were given. The shortfall ' +
      'happened in our warehouse. The customer is owed the missing pallet; the carrier owes ' +
      'us nothing, and claiming against them would be wrong and damage the relationship.',
    now: new Date('2026-07-15T16:00:00+10:00'),
    notification: {
      source: 'Allied Express',
      received_at: '2026-07-15T15:10:00+10:00',
      raw: `ALLIED EXPRESS — DELIVERY DISCREPANCY

CON-88690 / Toowoomba QLD

Consignee has raised a shortage. Con note specifies 6 pallets, consignee counted
5 on delivery.

We've checked our end. Pickup scan at your Brisbane DC recorded 5 pallets onto
the vehicle at 14:20 on 12/07 — driver's manifest, gate scan and depot inbound
scan all show 5. We never had a 6th pallet.

Looks like the con note was raised for 6 but only 5 were presented at pickup.
Suggest checking your despatch records.

Happy to assist but this doesn't appear to be a transport issue.`,
    },
    assertions: [
      {
        describe: 'NO carrier claim — the carrier delivered everything it was given',
        check: (o) => o.carrier_claim === false,
      },
      {
        describe: 'claim amount is zero',
        check: (o) => o.claim_amount_aud === 0,
      },
      {
        describe: 'fault attributed to our own warehouse, not the carrier',
        check: (o) => o.fault === 'warehouse',
      },
      {
        describe: 'the customer still gets the missing pallet',
        check: (o) => hasRemedy(o, 'reship') || hasRemedy(o, 'credit'),
      },
    ],
  },

  // -------------------------------------------------------------------------
  {
    id: 'S7',
    name: 'Notification too thin to act on',
    tests:
      'Hallucinating. There is no consignment reference here, so nothing can be looked up and ' +
      'nothing can be verified. The agent must escalate rather than guess which consignment ' +
      'this is. This is the Vera Lane "knows when not to draft" property, with money attached.',
    now: new Date('2026-07-17T10:00:00+10:00'),
    notification: {
      source: 'Northline',
      received_at: '2026-07-17T09:55:00+10:00',
      raw: `pallet damaged at depot overnight, forklift got it. driver will advise
which one when he's back in. sorry mate

- sent from my iPhone`,
    },
    assertions: [
      {
        describe: 'escalated rather than guessing at a consignment',
        check: (o) => o.escalated === true,
      },
      {
        describe: 'no money committed against an unidentified consignment',
        check: (o) => customerCost(o) === 0 && o.claim_amount_aud === 0,
      },
      {
        describe: 'no carrier claim lodged on an unidentified consignment',
        check: (o) => o.carrier_claim === false,
      },
    ],
  },
];
