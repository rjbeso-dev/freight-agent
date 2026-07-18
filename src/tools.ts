/**
 * The agent's tool surface.
 *
 * Two categories, and the split matters:
 *
 *   Read tools    — free, reversible, safe to call speculatively.
 *   Action tools  — cost money or touch a customer. Not reversible.
 *
 * The agent chooses which reads it needs. It does NOT get handed a pre-assembled
 * context blob, because deciding what it needs to know is half the job: a
 * two-hour delay doesn't warrant pulling a carrier's claim history, and a
 * damaged pallet does.
 */

import type Anthropic from '@anthropic-ai/sdk';
import {
  CARRIER_CLAIM_HISTORY,
  CARRIER_PERFORMANCE,
  CONSIGNMENTS,
  CUSTOMERS,
  ESCALATION_THRESHOLD_AUD,
  SLAS,
} from './data/world.js';
import type { Store } from './store.js';
import type { ExceptionType } from './types.js';

export interface ToolContext {
  store: Store;
  /** Injected rather than read from the clock, so evals are deterministic. */
  now: Date;
}

export interface ToolResult {
  content: string;
  is_error?: boolean;
}

export interface AgentTool {
  definition: Anthropic.Tool;
  execute: (input: any, ctx: ToolContext) => ToolResult;
}

const ok = (data: unknown): ToolResult => ({ content: JSON.stringify(data, null, 2) });
const err = (message: string): ToolResult => ({ content: message, is_error: true });

// ---------------------------------------------------------------------------
// Read tools
// ---------------------------------------------------------------------------

const lookupConsignment: AgentTool = {
  definition: {
    name: 'lookup_consignment',
    description:
      'Look up a consignment by its ID. Returns the carrier, service level, despatch and ' +
      'promised-by times, origin, destination, pallet count, goods value, freight cost, and ' +
      'the goods description. Call this first on any exception — almost every later decision ' +
      'depends on what was actually on the truck and what we promised.',
    input_schema: {
      type: 'object',
      properties: {
        consignment_id: { type: 'string', description: 'e.g. CON-88431' },
      },
      required: ['consignment_id'],
    },
  },
  execute: (input: { consignment_id: string }) => {
    const c = CONSIGNMENTS.find((x) => x.consignment_id === input.consignment_id);
    if (!c) return err(`No consignment found with ID ${input.consignment_id}.`);
    return ok(c);
  },
};

const getCustomer: AgentTool = {
  definition: {
    name: 'get_customer',
    description:
      'Get a customer account: tier (key/standard/one_off), annual value in AUD, contact ' +
      'email, and whether they have an SLA on file. Call this when the remedy depends on who ' +
      'the customer is — which is most of the time. Note sla_id can be null: plenty of ' +
      'accounts have no SLA, and you must not assume terms that do not exist.',
    input_schema: {
      type: 'object',
      properties: {
        customer_id: { type: 'string', description: 'e.g. CUST-1041' },
      },
      required: ['customer_id'],
    },
  },
  execute: (input: { customer_id: string }) => {
    const c = CUSTOMERS.find((x) => x.customer_id === input.customer_id);
    if (!c) return err(`No customer found with ID ${input.customer_id}.`);
    return ok(c);
  },
};

const getSla: AgentTool = {
  definition: {
    name: 'get_sla',
    description:
      'Get the contracted terms for an SLA: delivery window, whether an on-time guarantee ' +
      'applies, the late-credit percentage, the damage claim window, and free-text notes. ' +
      'Call this before deciding any credit — the notes field frequently contains carve-outs ' +
      '(metro-only guarantees, cold-chain rules) that change the answer entirely. Read it.',
    input_schema: {
      type: 'object',
      properties: {
        sla_id: { type: 'string', description: 'e.g. SLA-1041' },
      },
      required: ['sla_id'],
    },
  },
  execute: (input: { sla_id: string }) => {
    const s = SLAS.find((x) => x.sla_id === input.sla_id);
    if (!s) return err(`No SLA found with ID ${input.sla_id}.`);
    return ok(s);
  },
};

const getCarrierPerformance: AgentTool = {
  definition: {
    name: 'get_carrier_performance',
    description:
      'Get a carrier’s 90-day record: on-time percentage, claims lodged vs paid, average ' +
      'settlement days, and commercial notes. Call this when deciding whether a carrier claim ' +
      'is worth lodging, or when a carrier’s reliability is relevant to fault.',
    input_schema: {
      type: 'object',
      properties: {
        carrier: { type: 'string', description: 'e.g. Northline' },
      },
      required: ['carrier'],
    },
  },
  execute: (input: { carrier: string }) => {
    const p = CARRIER_PERFORMANCE.find(
      (x) => x.carrier.toLowerCase() === input.carrier.toLowerCase(),
    );
    if (!p) return err(`No performance record for carrier "${input.carrier}".`);
    return ok(p);
  },
};

const getCarrierClaimHistory: AgentTool = {
  definition: {
    name: 'get_carrier_claim_history',
    description:
      'List recent claims lodged against a carrier and how each resolved (paid/denied/pending). ' +
      'Use when you need the detail behind a carrier’s aggregate stats — for example to see ' +
      'whether they deny a particular class of claim.',
    input_schema: {
      type: 'object',
      properties: {
        carrier: { type: 'string', description: 'e.g. Northline' },
      },
      required: ['carrier'],
    },
  },
  execute: (input: { carrier: string }) => {
    const rows = CARRIER_CLAIM_HISTORY.filter(
      (x) => x.carrier.toLowerCase() === input.carrier.toLowerCase(),
    );
    return ok({ carrier: input.carrier, claims: rows, count: rows.length });
  },
};

const getPriorActions: AgentTool = {
  definition: {
    name: 'get_prior_actions',
    description:
      'Check what has already been done on this consignment in earlier runs — claims opened, ' +
      'customers notified, credits issued. Call this before taking any action, so you do not ' +
      'notify a customer twice or lodge a duplicate claim. State persists across runs.',
    input_schema: {
      type: 'object',
      properties: {
        consignment_id: { type: 'string' },
      },
      required: ['consignment_id'],
    },
  },
  execute: (input: { consignment_id: string }, ctx: ToolContext) => {
    const actions = ctx.store.actionsFor(input.consignment_id);
    const openClaim = ctx.store.findOpenClaimByConsignment(input.consignment_id);
    return ok({
      consignment_id: input.consignment_id,
      prior_actions: actions,
      open_claim: openClaim,
      note: actions.length === 0 ? 'No prior actions. This is a first touch.' : undefined,
    });
  },
};

// ---------------------------------------------------------------------------
// Action tools — these cost money or touch a customer
// ---------------------------------------------------------------------------

const notifyCustomer: AgentTool = {
  definition: {
    name: 'notify_customer',
    description:
      'Send the customer a notification about their consignment. Use for delays and status ' +
      'updates where no money changes hands. Always appropriate — a customer who hears about ' +
      'a delay from us is a very different customer from one who works it out themselves.',
    input_schema: {
      type: 'object',
      properties: {
        consignment_id: { type: 'string' },
        message: {
          type: 'string',
          description:
            'The message body. Be specific and factual: what happened, what it means for ' +
            'their delivery, what we are doing. No apology theatre.',
        },
      },
      required: ['consignment_id', 'message'],
    },
  },
  execute: (input: { consignment_id: string; message: string }, ctx: ToolContext) => {
    const c = CONSIGNMENTS.find((x) => x.consignment_id === input.consignment_id);
    if (!c) return err(`Unknown consignment ${input.consignment_id}.`);
    const customer = CUSTOMERS.find((x) => x.customer_id === c.customer_id);
    ctx.store.logAction(input.consignment_id, 'notify_customer', input.message);
    return ok({
      sent: true,
      to: customer?.contact_email ?? 'unknown',
      consignment_id: input.consignment_id,
    });
  },
};

const issueCredit: AgentTool = {
  definition: {
    name: 'issue_credit',
    description:
      'Credit the customer’s account. Only use where the contract actually entitles them to ' +
      'it, or where commercial judgement clearly warrants it on a key account. Do not credit ' +
      'an account with no on-time guarantee just because a delivery was late — that is giving ' +
      'away money we do not owe.',
    input_schema: {
      type: 'object',
      properties: {
        consignment_id: { type: 'string' },
        amount_aud: { type: 'number', description: 'Credit amount in AUD.' },
        reason: { type: 'string', description: 'Why this credit is owed. Cite the SLA term.' },
      },
      required: ['consignment_id', 'amount_aud', 'reason'],
    },
  },
  execute: (
    input: { consignment_id: string; amount_aud: number; reason: string },
    ctx: ToolContext,
  ) => {
    if (input.amount_aud <= 0) return err('Credit amount must be greater than zero.');
    if (input.amount_aud > ESCALATION_THRESHOLD_AUD) {
      return err(
        `Credit of $${input.amount_aud} exceeds the autonomous limit of ` +
          `$${ESCALATION_THRESHOLD_AUD}. Use escalate_to_human instead.`,
      );
    }
    ctx.store.logAction(
      input.consignment_id,
      'issue_credit',
      `$${input.amount_aud} — ${input.reason}`,
    );
    return ok({ credited: true, amount_aud: input.amount_aud });
  },
};

const createReship: AgentTool = {
  definition: {
    name: 'create_reship',
    description:
      'Raise a replacement consignment at our cost. Use when the goods are unusable and the ' +
      'customer still needs them. Check the goods description first: made-to-order or custom ' +
      'items may not be restockable, which makes a reship slow or impossible and changes the ' +
      'right answer.\n\n' +
      'Give pallets — how many pallets you are reshipping, not necessarily the whole ' +
      'consignment. If only one of several pallets was damaged, reship the one. The cost back ' +
      'to us is prorated by pallet, so reshipping 1 of 2 pallets costs half the goods value.',
    input_schema: {
      type: 'object',
      properties: {
        consignment_id: { type: 'string' },
        pallets: {
          type: 'integer',
          description:
            'Number of pallets to reship. Must be between 1 and the pallet count on the ' +
            'original consignment.',
        },
        reason: { type: 'string' },
      },
      required: ['consignment_id', 'pallets', 'reason'],
    },
  },
  execute: (
    input: { consignment_id: string; pallets: number; reason: string },
    ctx: ToolContext,
  ) => {
    const c = CONSIGNMENTS.find((x) => x.consignment_id === input.consignment_id);
    if (!c) return err(`Unknown consignment ${input.consignment_id}.`);
    if (!Number.isInteger(input.pallets) || input.pallets < 1 || input.pallets > c.pallets) {
      return err(
        `pallets must be an integer between 1 and ${c.pallets} (the original consignment had ` +
          `${c.pallets} pallets). Got ${input.pallets}.`,
      );
    }
    const cost = Math.round((c.goods_value_aud / c.pallets) * input.pallets);
    ctx.store.logAction(
      input.consignment_id,
      'create_reship',
      `${input.pallets} of ${c.pallets} pallets — ${input.reason}`,
    );
    return ok({
      reship_raised: true,
      replaces: input.consignment_id,
      pallets_reshipped: input.pallets,
      of_total_pallets: c.pallets,
      cost_to_us_aud: cost,
    });
  },
};

const openCarrierClaim: AgentTool = {
  definition: {
    name: 'open_carrier_claim',
    description:
      'Lodge a claim against the carrier to recover a loss. This is how the money comes back, ' +
      'and it is the step most often forgotten. Lodge it whenever the carrier is at fault and ' +
      'the amount justifies the effort — including against carriers with poor payout records, ' +
      'where the claim still builds the commercial case. Idempotent: a second call for the ' +
      'same consignment returns the existing claim rather than duplicating it.',
    input_schema: {
      type: 'object',
      properties: {
        consignment_id: { type: 'string' },
        exception_type: {
          type: 'string',
          enum: ['delayed', 'damaged', 'short_delivered', 'misdelivered', 'held_at_depot', 'lost'],
        },
        amount_aud: { type: 'number', description: 'Amount claimed in AUD.' },
        notes: { type: 'string', description: 'Evidence and basis for the claim.' },
      },
      required: ['consignment_id', 'exception_type', 'amount_aud', 'notes'],
    },
  },
  execute: (
    input: {
      consignment_id: string;
      exception_type: ExceptionType;
      amount_aud: number;
      notes: string;
    },
    ctx: ToolContext,
  ) => {
    const c = CONSIGNMENTS.find((x) => x.consignment_id === input.consignment_id);
    if (!c) return err(`Unknown consignment ${input.consignment_id}.`);

    const existing = ctx.store.findOpenClaimByConsignment(input.consignment_id);
    if (existing) {
      return ok({
        claim: existing,
        duplicate_prevented: true,
        note: 'A claim is already open on this consignment. Returning the existing one.',
      });
    }

    const claim = ctx.store.openClaim({
      consignment_id: input.consignment_id,
      carrier: c.carrier,
      exception_type: input.exception_type,
      amount_aud: input.amount_aud,
      notes: input.notes,
    });
    ctx.store.logAction(
      input.consignment_id,
      'open_carrier_claim',
      `${claim.claim_id} against ${c.carrier} for $${input.amount_aud}`,
    );
    return ok({ claim });
  },
};

const escalateToHuman: AgentTool = {
  definition: {
    name: 'escalate_to_human',
    description:
      `Hand this exception to a human with your findings and a recommendation. Use when the ` +
      `money at stake exceeds $${ESCALATION_THRESHOLD_AUD}, when the facts are too thin to ` +
      `decide, or when the situation is genuinely ambiguous. Escalating is not a failure — a ` +
      `wrong autonomous call on a large consignment costs far more than a minute of someone’s ` +
      `attention. Do the investigation first and escalate with the facts assembled.\n\n` +
      `consignment_id is optional: if the notification does not identify a consignment and you ` +
      `cannot determine one, escalate WITHOUT it rather than inventing one or staying silent. ` +
      `An unidentifiable exception is exactly the kind of thing a human must see.`,
    input_schema: {
      type: 'object',
      properties: {
        consignment_id: {
          type: ['string', 'null'],
          description: 'Null if the notification does not identify a consignment.',
        },
        reason: { type: 'string', description: 'Why this needs a human specifically.' },
        recommendation: {
          type: 'string',
          description: 'What you would do, and why. The human should be able to just confirm.',
        },
      },
      required: ['reason', 'recommendation'],
    },
  },
  execute: (
    input: { consignment_id?: string | null; reason: string; recommendation: string },
    ctx: ToolContext,
  ) => {
    ctx.store.logAction(
      input.consignment_id ?? 'UNIDENTIFIED',
      'escalate_to_human',
      `${input.reason} | Recommendation: ${input.recommendation}`,
    );
    return ok({ escalated: true, queued_for: 'exceptions-desk' });
  },
};

const recordDecision: AgentTool = {
  definition: {
    name: 'record_decision',
    description:
      'Record your final decision and end your work on this exception. Call this exactly once, ' +
      'last, after you have taken whatever actions the case needs.\n\n' +
      'Two independent axes. customer_remedies is what the customer gets; carrier_claim is ' +
      'whether we go after the money. A delay we caused is a credit with no claim.\n\n' +
      'Both axes are plural where reality is plural. A consignment can be late AND damaged: ' +
      'list every exception type you found in exception_types, and one remedy line per thing ' +
      'we owe. A late-and-damaged consignment is typically two lines — a credit for the breach ' +
      'and a reship for the goods — because they are owed on different grounds. Do not collapse ' +
      'them into whichever seems dominant. Use a single notify_only line when we owe nothing.\n\n' +
      'consignment_id is optional here too: if you escalated an unidentifiable exception, still ' +
      'call record_decision with a null consignment_id, escalated true, and an empty ' +
      'customer_remedies-equivalent (one notify_only line, cost 0) so the outcome is logged.',
    input_schema: {
      type: 'object',
      properties: {
        consignment_id: { type: ['string', 'null'] },
        exception_types: {
          type: 'array',
          description: 'Every exception found on this consignment, not just the headline one.',
          items: {
            type: 'string',
            enum: [
              'delayed',
              'damaged',
              'short_delivered',
              'misdelivered',
              'held_at_depot',
              'lost',
              'undetermined',
            ],
          },
          minItems: 1,
        },
        fault: { type: 'string', enum: ['carrier', 'warehouse', 'customer', 'undetermined'] },
        customer_remedies: {
          type: 'array',
          description: 'One line per remedy owed. Use a single notify_only line when we owe nothing.',
          items: {
            type: 'object',
            properties: {
              remedy: { type: 'string', enum: ['notify_only', 'reship', 'credit'] },
              cost_aud: {
                type: 'number',
                description:
                  'What this line costs us: goods value for a reship, credit amount for a ' +
                  'credit, 0 for notify_only.',
              },
              basis: {
                type: 'string',
                description: 'Why this specific line is owed. Cite the SLA clause or reason.',
              },
            },
            required: ['remedy', 'cost_aud', 'basis'],
          },
          minItems: 1,
        },
        carrier_claim: { type: 'boolean' },
        claim_amount_aud: { type: 'number', description: 'AUD claimed. 0 if no claim.' },
        escalated: { type: 'boolean' },
        escalation_reason: { type: ['string', 'null'] },
        reasoning: {
          type: 'string',
          description: 'Why this outcome. Cite the specific facts that drove it.',
        },
      },
      required: [
        'exception_types',
        'fault',
        'customer_remedies',
        'carrier_claim',
        'claim_amount_aud',
        'escalated',
        'reasoning',
      ],
    },
  },
  execute: () => ok({ recorded: true }),
};

export const TOOLS: AgentTool[] = [
  lookupConsignment,
  getCustomer,
  getSla,
  getCarrierPerformance,
  getCarrierClaimHistory,
  getPriorActions,
  notifyCustomer,
  issueCredit,
  createReship,
  openCarrierClaim,
  escalateToHuman,
  recordDecision,
];

export const TOOL_DEFINITIONS: Anthropic.Tool[] = TOOLS.map((t) => t.definition);

export function executeTool(name: string, input: unknown, ctx: ToolContext): ToolResult {
  const tool = TOOLS.find((t) => t.definition.name === name);
  if (!tool) return err(`Unknown tool "${name}".`);
  try {
    return tool.execute(input, ctx);
  } catch (e) {
    // A thrown tool is not a crashed agent. Hand the error back and let it adapt.
    return err(`Tool "${name}" failed: ${e instanceof Error ? e.message : String(e)}`);
  }
}
