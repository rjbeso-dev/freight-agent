/**
 * Domain types for the freight exception agent.
 *
 * The vocabulary here is deliberately the one a 3PL actually uses, not a
 * generic "ticket" abstraction. An exception is not a support ticket: it has a
 * consignment behind it, a carrier at fault or not, and money on both sides.
 */

/** What actually went wrong with the delivery. */
export type ExceptionType =
  | 'delayed'
  | 'damaged'
  | 'short_delivered'
  | 'misdelivered'
  | 'held_at_depot'
  | 'lost';

/**
 * What we do for the customer.
 *
 * These are not mutually exclusive, which is why ExceptionOutcome carries a
 * list. A single consignment can arrive late AND damaged: that is a freight
 * credit for the breach and a reship for the goods, and they are owed on
 * different grounds. The agent found this case on the first run against a
 * schema that only allowed one — the data was right and the model was wrong.
 */
export type CustomerRemedy =
  | 'notify_only' // Tell them, do nothing else. Most minor delays land here.
  | 'reship' // Send replacement goods at our cost.
  | 'credit'; // Credit their account.

/** One remedy, with the money and the grounds attached to it. */
export interface RemedyLine {
  remedy: CustomerRemedy;
  /** AUD this line costs us. Goods value for a reship, credit amount for a credit, 0 to notify. */
  cost_aud: number;
  /** Why this specific remedy is owed. Cite the SLA clause or the commercial reason. */
  basis: string;
}

/** Who ate the cost. Drives whether a carrier claim is even possible. */
export type FaultParty = 'carrier' | 'warehouse' | 'customer' | 'undetermined';

export type ServiceLevel = 'standard' | 'express' | 'same_day';

/**
 * Account tier. This is not cosmetic: it changes the remedy. A two-hour delay
 * on a key account with an on-time guarantee is a credit; the same delay on a
 * one-off retail order is a notification.
 */
export type AccountTier = 'key' | 'standard' | 'one_off';

export interface Customer {
  customer_id: string;
  name: string;
  tier: AccountTier;
  /** Trailing 12-month revenue, AUD. The number that decides how hard we fight. */
  annual_value_aud: number;
  contact_email: string;
  /** Some accounts genuinely have no SLA. The agent must cope with that. */
  sla_id: string | null;
}

export interface Sla {
  sla_id: string;
  customer_id: string;
  service_level: ServiceLevel;
  /** Delivery window in hours from despatch. Breach past this is claimable. */
  delivery_window_hours: number;
  /** Does the contract promise money back on a late delivery? */
  on_time_guarantee: boolean;
  /** Credit owed as a percentage of freight cost when the guarantee is breached. */
  late_credit_pct: number;
  /** Days from delivery to lodge a damage claim. Miss it and the money is gone. */
  damage_claim_window_days: number;
  notes: string;
}

export interface Consignment {
  consignment_id: string;
  customer_id: string;
  carrier: string;
  service_level: ServiceLevel;
  despatched_at: string; // ISO 8601
  promised_by: string; // ISO 8601
  origin: string;
  destination: string;
  pallets: number;
  /** Value of the goods, AUD. What a reship or credit actually costs us. */
  goods_value_aud: number;
  /** What we paid the carrier. The base for late-delivery credits. */
  freight_cost_aud: number;
  /** Free-text. Realistically inconsistent: some are useful, some are noise. */
  goods_description: string;
}

export interface CarrierClaimRecord {
  claim_id: string;
  carrier: string;
  lodged_at: string;
  exception_type: ExceptionType;
  amount_aud: number;
  outcome: 'paid' | 'denied' | 'pending';
}

export interface CarrierPerformance {
  carrier: string;
  /** Percentage of consignments delivered inside the promised window, last 90 days. */
  on_time_pct_90d: number;
  /** Claims lodged against this carrier in the last 90 days. */
  claims_lodged_90d: number;
  claims_paid_90d: number;
  /** Days it typically takes them to settle. Affects whether chasing is worth it. */
  avg_settlement_days: number;
  notes: string;
}

/**
 * The raw inbound event. This is what the carrier actually sends us, and it is
 * deliberately hostile: free text, inconsistent field names, missing data,
 * and no reliable statement of what went wrong. Working that out is the job.
 */
export interface CarrierNotification {
  /** Which carrier's system this came from. Formats differ wildly between them. */
  source: string;
  received_at: string; // ISO 8601
  /** The unparsed payload. Some carriers send JSON, some send an email body. */
  raw: string;
}

/** A claim we have opened against a carrier. Persisted, chased, and closed. */
export interface Claim {
  claim_id: string;
  consignment_id: string;
  carrier: string;
  exception_type: ExceptionType;
  amount_aud: number;
  opened_at: string;
  status: 'open' | 'chasing' | 'settled' | 'denied' | 'abandoned';
  follow_ups_sent: number;
  last_contact_at: string | null;
  notes: string;
}

/**
 * The agent's decision on one exception. This is the unit the evals grade.
 *
 * Two independent axes live here. `customer_remedies` is what the customer
 * gets; `carrier_claim` is whether we go after the money. They do not move
 * together: a delay we caused is a credit with no claim, and a lost pallet for
 * a lapsed account can be a claim with no customer remedy at all.
 */
export interface ExceptionOutcome {
  consignment_id: string;
  /** A consignment can have more than one thing wrong with it. Late AND damaged is common. */
  exception_types: (ExceptionType | 'undetermined')[];
  fault: FaultParty;
  /** One or more remedies. Use a single notify_only line when we owe nothing. */
  customer_remedies: RemedyLine[];
  /** Do we lodge a claim against the carrier? */
  carrier_claim: boolean;
  /** AUD we are claiming back. Zero when carrier_claim is false. */
  claim_amount_aud: number;
  /** Did the agent hand this to a human instead of deciding? */
  escalated: boolean;
  escalation_reason: string | null;
  reasoning: string;
}

// --- Helpers so callers and evals don't re-derive these everywhere ---

/** Total AUD this decision costs us on the customer side. */
export function customerCost(o: ExceptionOutcome): number {
  return o.customer_remedies.reduce((sum, r) => sum + r.cost_aud, 0);
}

export function hasRemedy(o: ExceptionOutcome, remedy: CustomerRemedy): boolean {
  return o.customer_remedies.some((r) => r.remedy === remedy);
}

/** True when the only thing we did for the customer was tell them. */
export function isNotifyOnly(o: ExceptionOutcome): boolean {
  return o.customer_remedies.every((r) => r.remedy === 'notify_only');
}
