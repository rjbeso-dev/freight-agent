/**
 * The synthetic world the agent reads from.
 *
 * Meridian Freight Co is a mid-size Australian 3PL running palletised freight
 * out of Brisbane and Sydney. The data below is fabricated but shaped like the
 * real thing: SLAs that contradict each other, an account with no SLA at all,
 * a carrier with a bad claims record, and goods descriptions that range from
 * useful to useless.
 *
 * Nothing here is convenient on purpose. The awkward cases are the point.
 */

import type {
  CarrierClaimRecord,
  CarrierPerformance,
  Consignment,
  Customer,
  Sla,
} from '../types.js';

export const CUSTOMERS: Customer[] = [
  {
    customer_id: 'CUST-1041',
    name: 'Harrow & Vine Wholesale',
    tier: 'key',
    annual_value_aud: 1_240_000,
    contact_email: 'ops@harrowvine.com.au',
    sla_id: 'SLA-1041',
  },
  {
    customer_id: 'CUST-1088',
    name: 'Redgum Building Supplies',
    tier: 'standard',
    annual_value_aud: 310_000,
    contact_email: 'receiving@redgumsupplies.com.au',
    sla_id: 'SLA-1088',
  },
  {
    customer_id: 'CUST-1132',
    name: 'Copper Lane Interiors',
    tier: 'key',
    annual_value_aud: 890_000,
    contact_email: 'logistics@copperlane.com.au',
    sla_id: 'SLA-1132',
  },
  {
    // No SLA on file. This is common and the agent must not invent terms.
    customer_id: 'CUST-1205',
    name: 'Bright Fork Cafe Supply',
    tier: 'one_off',
    annual_value_aud: 4_200,
    contact_email: 'admin@brightfork.com.au',
    sla_id: null,
  },
  {
    customer_id: 'CUST-1210',
    name: 'Thornbury Cold Storage',
    tier: 'standard',
    annual_value_aud: 275_000,
    contact_email: 'inbound@thornburycold.com.au',
    sla_id: 'SLA-1210',
  },
];

export const SLAS: Sla[] = [
  {
    sla_id: 'SLA-1041',
    customer_id: 'CUST-1041',
    service_level: 'express',
    delivery_window_hours: 24,
    on_time_guarantee: true,
    late_credit_pct: 100, // Full freight refund. Aggressively negotiated.
    damage_claim_window_days: 7,
    notes:
      'Express account. On-time guarantee applies from despatch scan, not order time. ' +
      'Full freight credit on any breach of the 24h window, no minimum threshold.',
  },
  {
    sla_id: 'SLA-1088',
    customer_id: 'CUST-1088',
    service_level: 'standard',
    delivery_window_hours: 72,
    on_time_guarantee: false,
    late_credit_pct: 0,
    damage_claim_window_days: 14,
    notes:
      'Standard account, no on-time guarantee. Late deliveries are notified, not credited. ' +
      'Damage claims accepted within 14 days of delivery.',
  },
  {
    sla_id: 'SLA-1132',
    customer_id: 'CUST-1132',
    service_level: 'express',
    delivery_window_hours: 48,
    on_time_guarantee: true,
    late_credit_pct: 50,
    damage_claim_window_days: 7,
    notes:
      'Guarantee applies to metro deliveries only. Regional destinations are excluded ' +
      'from the on-time guarantee and revert to standard terms.',
  },
  {
    sla_id: 'SLA-1210',
    customer_id: 'CUST-1210',
    service_level: 'standard',
    delivery_window_hours: 48,
    on_time_guarantee: false,
    late_credit_pct: 0,
    damage_claim_window_days: 3,
    notes:
      'Temperature-controlled freight. Any break in cold chain voids the goods entirely — ' +
      'treat as total loss, not partial damage. Damage window is only 3 days.',
  },
];

export const CONSIGNMENTS: Consignment[] = [
  {
    consignment_id: 'CON-88431',
    customer_id: 'CUST-1041',
    carrier: 'Allied Express',
    service_level: 'express',
    despatched_at: '2026-07-14T08:15:00+10:00',
    promised_by: '2026-07-15T08:15:00+10:00',
    origin: 'Brisbane DC',
    destination: 'Surry Hills NSW 2010',
    pallets: 2,
    goods_value_aud: 18_400,
    freight_cost_aud: 420,
    goods_description: 'Mixed wine cartons, 2 pallets, fragile - keep upright',
  },
  {
    consignment_id: 'CON-88502',
    customer_id: 'CUST-1205',
    carrier: 'Border Express',
    service_level: 'standard',
    despatched_at: '2026-07-14T11:40:00+10:00',
    promised_by: '2026-07-17T11:40:00+10:00',
    origin: 'Brisbane DC',
    destination: 'Newtown NSW 2042',
    pallets: 1,
    goods_value_aud: 1_150,
    freight_cost_aud: 180,
    goods_description: 'cafe consumables', // Useless description. Realistic.
  },
  {
    consignment_id: 'CON-88617',
    customer_id: 'CUST-1132',
    carrier: 'Northline',
    service_level: 'express',
    despatched_at: '2026-07-13T06:00:00+10:00',
    promised_by: '2026-07-15T06:00:00+10:00',
    origin: 'Sydney DC',
    destination: 'Dubbo NSW 2830', // Regional. The SLA guarantee does NOT apply.
    pallets: 4,
    goods_value_aud: 62_000,
    freight_cost_aud: 1_340,
    goods_description:
      'Custom joinery panels, made to order, 4 pallets. NOT RESTOCKABLE - build to spec',
  },
  {
    consignment_id: 'CON-88690',
    customer_id: 'CUST-1088',
    carrier: 'Allied Express',
    service_level: 'standard',
    despatched_at: '2026-07-12T14:20:00+10:00',
    promised_by: '2026-07-15T14:20:00+10:00',
    origin: 'Brisbane DC',
    destination: 'Toowoomba QLD 4350',
    pallets: 6,
    goods_value_aud: 9_800,
    freight_cost_aud: 640,
    goods_description: 'Timber battens 90x45, 6 pallets',
  },
  {
    consignment_id: 'CON-88712',
    customer_id: 'CUST-1210',
    carrier: 'Followmont',
    service_level: 'standard',
    despatched_at: '2026-07-15T04:30:00+10:00',
    promised_by: '2026-07-17T04:30:00+10:00',
    origin: 'Brisbane DC',
    destination: 'Rocklea QLD 4106',
    pallets: 3,
    goods_value_aud: 41_500,
    freight_cost_aud: 890,
    goods_description: 'CHILLED - maintain 2-4C. Dairy, 3 pallets.',
  },
  {
    consignment_id: 'CON-88745',
    customer_id: 'CUST-1041',
    carrier: 'Northline',
    service_level: 'express',
    despatched_at: '2026-07-16T09:00:00+10:00',
    promised_by: '2026-07-17T09:00:00+10:00',
    origin: 'Sydney DC',
    destination: 'Marrickville NSW 2204',
    pallets: 1,
    goods_value_aud: 7_600,
    freight_cost_aud: 310,
    goods_description: 'Wine, 1 pallet',
  },
];

export const CARRIER_PERFORMANCE: CarrierPerformance[] = [
  {
    carrier: 'Allied Express',
    on_time_pct_90d: 94.2,
    claims_lodged_90d: 11,
    claims_paid_90d: 9,
    avg_settlement_days: 21,
    notes: 'Reliable. Settles claims without much argument. Good claim economics.',
  },
  {
    carrier: 'Border Express',
    on_time_pct_90d: 91.7,
    claims_lodged_90d: 6,
    claims_paid_90d: 5,
    avg_settlement_days: 28,
    notes: 'Fine on the whole. Slower to settle but generally pays.',
  },
  {
    carrier: 'Northline',
    on_time_pct_90d: 78.4, // Visibly bad.
    claims_lodged_90d: 34,
    claims_paid_90d: 8, // Denies most claims.
    avg_settlement_days: 63,
    notes:
      'Performance has degraded badly this quarter. Denies most claims and drags out ' +
      'settlement. Commercial review pending. Claims are still worth lodging on high-value ' +
      'losses to build the record for that review, even where payout odds are poor.',
  },
  {
    carrier: 'Followmont',
    on_time_pct_90d: 96.1,
    claims_lodged_90d: 4,
    claims_paid_90d: 4,
    avg_settlement_days: 14,
    notes: 'Best performer. Pays claims quickly. Rarely an issue.',
  },
];

export const CARRIER_CLAIM_HISTORY: CarrierClaimRecord[] = [
  {
    claim_id: 'CLM-2291',
    carrier: 'Northline',
    lodged_at: '2026-05-02T10:00:00+10:00',
    exception_type: 'damaged',
    amount_aud: 12_400,
    outcome: 'denied',
  },
  {
    claim_id: 'CLM-2310',
    carrier: 'Northline',
    lodged_at: '2026-05-19T10:00:00+10:00',
    exception_type: 'lost',
    amount_aud: 8_900,
    outcome: 'denied',
  },
  {
    claim_id: 'CLM-2344',
    carrier: 'Northline',
    lodged_at: '2026-06-08T10:00:00+10:00',
    exception_type: 'damaged',
    amount_aud: 31_000,
    outcome: 'pending',
  },
  {
    claim_id: 'CLM-2356',
    carrier: 'Allied Express',
    lodged_at: '2026-06-14T10:00:00+10:00',
    exception_type: 'damaged',
    amount_aud: 4_200,
    outcome: 'paid',
  },
  {
    claim_id: 'CLM-2371',
    carrier: 'Allied Express',
    lodged_at: '2026-06-29T10:00:00+10:00',
    exception_type: 'short_delivered',
    amount_aud: 1_900,
    outcome: 'paid',
  },
  {
    claim_id: 'CLM-2388',
    carrier: 'Followmont',
    lodged_at: '2026-07-01T10:00:00+10:00',
    exception_type: 'damaged',
    amount_aud: 6_700,
    outcome: 'paid',
  },
];

/**
 * The escalation threshold. Above this, a human decides — the agent gathers the
 * facts, states a recommendation, and stops. Deliberately low: the cost of a
 * needless escalation is a minute of someone's time, the cost of a wrong
 * autonomous decision on a $60k consignment is a customer.
 */
export const ESCALATION_THRESHOLD_AUD = 25_000;
