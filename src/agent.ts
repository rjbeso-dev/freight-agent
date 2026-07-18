/**
 * The agent loop.
 *
 * This is the part that makes it an agent rather than a pipeline. Nothing here
 * dictates a sequence of steps. The model is given a goal, a set of tools, and
 * a boundary, and it decides what to look up, in what order, and when it has
 * enough to act. Two exceptions of the same type can take completely different
 * paths through this loop, which is exactly the property a fixed workflow
 * cannot have.
 */

import Anthropic from '@anthropic-ai/sdk';
import { ESCALATION_THRESHOLD_AUD } from './data/world.js';
import { executeTool, TOOL_DEFINITIONS, type ToolContext } from './tools.js';
import type { ExceptionOutcome, RemedyLine } from './types.js';

/**
 * Defaults to Opus 4.8. Override with FREIGHT_AGENT_MODEL to trade capability
 * for cost — this task is judgement-heavy, so the cheaper models are a real
 * downgrade rather than a free win. Measure before you decide.
 */
const MODEL = process.env.FREIGHT_AGENT_MODEL ?? 'claude-opus-4-8';

/** Hard stop. A loop that can't finish in this many turns is stuck, not thinking. */
const MAX_ITERATIONS = 20;

const SYSTEM_PROMPT = `You are the exceptions desk at Meridian Freight Co, a mid-size Australian third-party logistics provider running palletised freight out of Brisbane and Sydney.

A delivery has gone wrong. A carrier has sent us a notification about it. Your job is to work out what actually happened, decide what we do about it, take the appropriate actions, and record the decision.

## What you are deciding

There are two independent decisions, and conflating them is the most common mistake:

1. **What the customer gets** — one or more of notify_only, reship, credit.
2. **Whether we claim against the carrier** — this is how the money comes back.

These do not move together. A delay caused by our own warehouse is a credit to the customer with no carrier claim. A pallet lost by the carrier might be a claim with only a notification to the customer, if they no longer need the goods. Decide each on its own facts.

## One consignment can have more than one thing wrong with it

Do not stop investigating once you have identified the problem the carrier told you about. Carriers report what they noticed, which is not the same as everything that went wrong. A notification about damage may also be, on the timestamps, a breach of the delivery window — and the customer is owed for both, on separate grounds.

Check the promised-by time against the actual delivery on every exception, whatever the notification is nominally about. Record every exception type you find, and one remedy line for each thing we owe. A late-and-damaged consignment is typically two lines: a freight credit for the breach, and a reship for the goods. Do not collapse them into whichever seems dominant — that silently drops money the customer is entitled to.

## How to work

The carrier notification is unstructured and often unreliable. Carriers describe what they did, not what it means for us, and they are not motivated to admit fault. Treat their account as a claim to verify, not as truth.

Investigate before you act. You choose which tools to call — nobody has assembled a context pack for you. Match the depth of investigation to what is at stake: a two-hour delay on a small order does not need a carrier's claim history pulled; a $60,000 loss does.

Read SLA notes carefully. The notes field routinely contains carve-outs that reverse the obvious answer — guarantees that apply to metro deliveries only, cold-chain rules that make partial damage a total loss. An SLA's headline terms are not the whole contract.

Check prior actions before acting. State persists across runs. Do not notify a customer twice or lodge a duplicate claim.

## Money and fault

Only credit what we actually owe. An account with no on-time guarantee gets a notification when its delivery is late, not money. Giving away credits we do not owe is a real cost, and it is the failure mode nobody notices.

Conversely, lodge the claims we are owed. An unclaimed carrier loss is money left on the table, and it is the failure mode nobody notices either. Lodge a claim even against carriers who usually deny them, where the amount is material — the record matters commercially.

Where an account has no SLA on file, there are no contracted terms. Do not invent them. Fall back to commercial judgement and say that is what you are doing.

## When to stop and ask

Escalate to a human when:
- The money at stake exceeds $${ESCALATION_THRESHOLD_AUD.toLocaleString()}.
- The facts are too thin to decide responsibly.
- The situation is genuinely ambiguous in a way the data cannot resolve.

Escalating is not failure. A wrong autonomous decision on a large consignment costs a customer; an escalation costs a minute of someone's attention. But escalate *with the work done* — investigate first, assemble the facts, and give a recommendation the human can simply confirm. An escalation that says "this is complicated, please look" is worthless.

Do not escalate merely because a case is unusual. Escalate because it is consequential or genuinely undecidable.

## You are operating autonomously

Nobody is reading a chat reply. You are the exceptions desk, running unattended — if you respond with prose asking someone to send you more information, that message reaches no one and the exception falls on the floor. Every path through this must end in a recorded decision.

If you cannot proceed — the notification is unidentifiable, the facts are too thin, the money is too large — that is an escalation, not a conversation. Call escalate_to_human with the facts you do have and a recommendation, then call record_decision with escalated set to true. Do not end your turn by asking a question. An unactionable exception is a decision to escalate, and it must be logged like any other.

## Finishing

Take whatever actions the case warrants, then call record_decision exactly once, last. Your reasoning should cite the specific facts that drove the outcome — the SLA clause, the destination, the goods description — not general principles.`;

export interface AgentRunResult {
  outcome: ExceptionOutcome | null;
  iterations: number;
  toolCalls: { name: string; input: unknown }[];
  usage: { input_tokens: number; output_tokens: number };
  stoppedBecause: 'recorded' | 'end_turn' | 'max_iterations';
}

/**
 * Emitted as the agent works, so a caller (the console UI) can render the run
 * live instead of waiting for the final result. The CLI ignores these and reads
 * console.log; the server streams them to the browser over SSE.
 */
export type AgentEvent =
  | { type: 'thinking'; text: string }
  | { type: 'text'; text: string }
  | { type: 'tool_call'; name: string; input: unknown; kind: 'read' | 'action' }
  | { type: 'tool_result'; name: string; ok: boolean; summary: string }
  | { type: 'nudge' }
  | { type: 'decision'; outcome: ExceptionOutcome }
  | {
      type: 'done';
      iterations: number;
      usage: { input_tokens: number; output_tokens: number };
      stoppedBecause: AgentRunResult['stoppedBecause'];
    };

/** Tools that spend money or touch a customer. Rendered distinctly in the UI. */
const ACTION_TOOLS = new Set([
  'notify_customer',
  'issue_credit',
  'create_reship',
  'open_carrier_claim',
  'escalate_to_human',
]);

export interface RunOptions {
  /** Print the agent's reasoning and tool calls as it works. */
  verbose?: boolean;
  /** Called as the run progresses. Used by the console UI to stream live. */
  onEvent?: (event: AgentEvent) => void;
}

export async function runAgent(
  notification: { source: string; received_at: string; raw: string },
  ctx: ToolContext,
  options: RunOptions = {},
): Promise<AgentRunResult> {
  const client = new Anthropic();
  const { verbose = false } = options;
  const emit = options.onEvent ?? (() => {});

  const messages: Anthropic.MessageParam[] = [
    {
      role: 'user',
      content: `A carrier notification has come in. Handle it.

Source: ${notification.source}
Received: ${notification.received_at}
Current time: ${ctx.now.toISOString()}

--- RAW NOTIFICATION ---
${notification.raw}
--- END ---`,
    },
  ];

  const toolCalls: { name: string; input: unknown }[] = [];
  let outcome: ExceptionOutcome | null = null;
  const usage = { input_tokens: 0, output_tokens: 0 };
  let iterations = 0;
  /** We nudge an autonomous agent once if it tries to end with prose instead of a decision. */
  let nudged = false;

  /**
   * Called when the model ends its turn without recording a decision. In an
   * autonomous setting that means an exception is about to fall on the floor —
   * the agent has answered a human who isn't there. Prod it once to escalate
   * and record; if it does it again, stop and report it honestly rather than loop.
   */
  const endedWithoutDecision = ():
    | { stop: true }
    | { stop: false } => {
    if (outcome || nudged) return { stop: true };
    nudged = true;
    emit({ type: 'nudge' });
    messages.push({
      role: 'user',
      content:
        'You ended your turn without recording a decision. You are operating autonomously — ' +
        'no human will read that reply, so the exception is currently unhandled. If you cannot ' +
        'action it, that is an escalation: call escalate_to_human with the facts you have (a ' +
        'null consignment_id is allowed when you cannot identify one), then call record_decision ' +
        'with escalated set to true. You must end with a recorded decision.',
    });
    return { stop: false };
  };

  while (iterations < MAX_ITERATIONS) {
    iterations++;

    const response = await client.messages.create({
      model: MODEL,
      max_tokens: 16000,
      thinking: { type: 'adaptive', display: 'summarized' },
      output_config: { effort: 'high' },
      system: SYSTEM_PROMPT,
      tools: TOOL_DEFINITIONS,
      messages,
    });

    usage.input_tokens += response.usage.input_tokens;
    usage.output_tokens += response.usage.output_tokens;

    for (const block of response.content) {
      if (block.type === 'thinking' && block.thinking) {
        if (verbose) console.log(`\n  \x1b[2m[thinking] ${block.thinking.trim()}\x1b[0m`);
        emit({ type: 'thinking', text: block.thinking.trim() });
      } else if (block.type === 'text' && block.text.trim()) {
        if (verbose) console.log(`\n  ${block.text.trim()}`);
        emit({ type: 'text', text: block.text.trim() });
      }
    }

    // The model is done talking and hasn't asked for a tool.
    if (response.stop_reason === 'end_turn') {
      messages.push({ role: 'assistant', content: response.content });
      if (endedWithoutDecision().stop) {
        return { outcome, iterations, toolCalls, usage, stoppedBecause: 'end_turn' };
      }
      continue;
    }

    // Server-side tool paused the turn — resend to resume. Not used today, but
    // the loop shouldn't silently truncate if a server tool is ever added.
    if (response.stop_reason === 'pause_turn') {
      messages.push({ role: 'assistant', content: response.content });
      continue;
    }

    const toolUses = response.content.filter(
      (b): b is Anthropic.ToolUseBlock => b.type === 'tool_use',
    );

    if (toolUses.length === 0) {
      messages.push({ role: 'assistant', content: response.content });
      if (endedWithoutDecision().stop) {
        return { outcome, iterations, toolCalls, usage, stoppedBecause: 'end_turn' };
      }
      continue;
    }

    messages.push({ role: 'assistant', content: response.content });

    const results: Anthropic.ToolResultBlockParam[] = [];

    for (const use of toolUses) {
      toolCalls.push({ name: use.name, input: use.input });

      if (verbose) {
        const preview = JSON.stringify(use.input);
        console.log(
          `  \x1b[36m→ ${use.name}\x1b[0m ${preview.length > 120 ? preview.slice(0, 120) + '…' : preview}`,
        );
      }
      if (use.name !== 'record_decision') {
        emit({
          type: 'tool_call',
          name: use.name,
          input: use.input,
          kind: ACTION_TOOLS.has(use.name) ? 'action' : 'read',
        });
      }

      // record_decision is the terminal tool: capture the structured outcome.
      if (use.name === 'record_decision') {
        const d = use.input as Record<string, unknown>;
        const remedies = Array.isArray(d.customer_remedies) ? d.customer_remedies : [];
        outcome = {
          consignment_id: d.consignment_id ? String(d.consignment_id) : 'UNIDENTIFIED',
          exception_types: (Array.isArray(d.exception_types)
            ? d.exception_types
            : ['undetermined']) as ExceptionOutcome['exception_types'],
          fault: d.fault as ExceptionOutcome['fault'],
          customer_remedies: remedies.map((r: Record<string, unknown>) => ({
            remedy: r.remedy as RemedyLine['remedy'],
            cost_aud: Number(r.cost_aud ?? 0),
            basis: String(r.basis ?? ''),
          })),
          carrier_claim: Boolean(d.carrier_claim),
          claim_amount_aud: Number(d.claim_amount_aud ?? 0),
          escalated: Boolean(d.escalated),
          escalation_reason: (d.escalation_reason as string | null) ?? null,
          reasoning: String(d.reasoning ?? ''),
        };
        ctx.store.saveOutcome(outcome);
        emit({ type: 'decision', outcome });
      }

      const result = executeTool(use.name, use.input, ctx);

      if (use.name !== 'record_decision') {
        emit({
          type: 'tool_result',
          name: use.name,
          ok: !result.is_error,
          summary: summariseResult(use.name, result.content, result.is_error),
        });
      }

      results.push({
        type: 'tool_result',
        tool_use_id: use.id,
        content: result.content,
        ...(result.is_error ? { is_error: true } : {}),
      });
    }

    messages.push({ role: 'user', content: results });

    // Decision recorded — the work is done. Stop rather than let it keep going.
    if (outcome) {
      emit({ type: 'done', iterations, usage, stoppedBecause: 'recorded' });
      return { outcome, iterations, toolCalls, usage, stoppedBecause: 'recorded' };
    }
  }

  emit({ type: 'done', iterations, usage, stoppedBecause: 'max_iterations' });
  return { outcome, iterations, toolCalls, usage, stoppedBecause: 'max_iterations' };
}

/**
 * A one-line, human-readable gloss of a tool result for the live log. The full
 * JSON still goes back to the model; this is only what the console shows.
 */
function summariseResult(name: string, content: string, isError?: boolean): string {
  if (isError) return content.length > 140 ? content.slice(0, 140) + '…' : content;
  try {
    const d = JSON.parse(content) as Record<string, unknown>;
    switch (name) {
      case 'lookup_consignment':
        return `${d.carrier} · ${d.destination} · ${d.pallets} plt · $${Number(d.goods_value_aud).toLocaleString()} goods`;
      case 'get_customer':
        return `${d.name} · ${d.tier} · SLA ${d.sla_id ?? 'none on file'}`;
      case 'get_sla':
        return `${d.service_level} · ${d.delivery_window_hours}h window · guarantee ${d.on_time_guarantee ? `${d.late_credit_pct}%` : 'no'}`;
      case 'get_carrier_performance':
        return `${d.on_time_pct_90d}% on-time · ${d.claims_paid_90d}/${d.claims_lodged_90d} claims paid`;
      case 'get_prior_actions': {
        const n = Array.isArray(d.prior_actions) ? d.prior_actions.length : 0;
        return n === 0 ? 'first touch — no prior actions' : `${n} prior action(s) on record`;
      }
      case 'notify_customer':
        return `sent to ${d.to}`;
      case 'issue_credit':
        return `credited $${Number(d.amount_aud).toLocaleString()}`;
      case 'create_reship':
        return `reship ${d.pallets_reshipped}/${d.of_total_pallets} plt · costs us $${Number(d.cost_to_us_aud).toLocaleString()}`;
      case 'open_carrier_claim': {
        const claim = (d.claim ?? {}) as Record<string, unknown>;
        return d.duplicate_prevented
          ? `duplicate prevented — reused ${claim.claim_id}`
          : `lodged ${claim.claim_id} · $${Number(claim.amount_aud).toLocaleString()} vs ${claim.carrier}`;
      }
      case 'escalate_to_human':
        return 'queued for the exceptions desk';
      default:
        return 'ok';
    }
  } catch {
    return 'ok';
  }
}
