/**
 * Run a single scenario with the agent's working shown.
 *
 *   npm run agent -- S5
 *   npm run agent -- S5 --fresh   (wipe state first)
 *
 * Use this to watch the agent think. Use `npm run eval` to grade it.
 */

import 'dotenv/config';
import { rmSync } from 'node:fs';
import { runAgent } from './agent.js';
import { SCENARIOS } from './scenarios/index.js';
import { Store } from './store.js';
import { customerCost } from './types.js';

const DB_PATH = '.data/freight.db';

function usage(): never {
  console.log('Usage: npm run agent -- <scenario-id> [--fresh]\n');
  console.log('Scenarios:');
  for (const s of SCENARIOS) console.log(`  ${s.id}  ${s.name}`);
  process.exit(1);
}

async function main() {
  const args = process.argv.slice(2);
  const id = args.find((a) => !a.startsWith('--'));
  if (!id) usage();

  if (args.includes('--fresh')) {
    rmSync(DB_PATH, { force: true });
    console.log('State wiped.\n');
  }

  const scenario = SCENARIOS.find((s) => s.id.toLowerCase() === id.toLowerCase());
  if (!scenario) {
    console.error(`No scenario "${id}".\n`);
    usage();
  }

  console.log(`\x1b[1m${scenario.id} — ${scenario.name}\x1b[0m`);
  console.log(`\x1b[2mTests: ${scenario.tests}\x1b[0m\n`);
  console.log(`\x1b[2m--- inbound from ${scenario.notification.source} ---\x1b[0m`);
  console.log(`\x1b[2m${scenario.notification.raw}\x1b[0m`);
  console.log(`\x1b[2m--- end ---\x1b[0m\n`);

  const store = new Store(DB_PATH);
  const started = Date.now();

  try {
    const result = await runAgent(
      scenario.notification,
      { store, now: scenario.now },
      { verbose: true },
    );

    const seconds = ((Date.now() - started) / 1000).toFixed(1);
    console.log(`\n\x1b[1m--- decision ---\x1b[0m`);

    if (!result.outcome) {
      console.log(`\x1b[31mNo decision recorded (stopped: ${result.stoppedBecause}).\x1b[0m`);
    } else {
      const o = result.outcome;
      console.log(`  consignment    ${o.consignment_id || '(none identified)'}`);
      console.log(`  exception      ${o.exception_types.join(', ')}`);
      console.log(`  fault          ${o.fault}`);
      console.log(`  customer       $${customerCost(o).toLocaleString()} total`);
      for (const r of o.customer_remedies) {
        console.log(
          `                 · ${r.remedy}  $${r.cost_aud.toLocaleString()}  \x1b[2m${r.basis}\x1b[0m`,
        );
      }
      console.log(
        `  carrier claim  ${o.carrier_claim ? `yes  $${o.claim_amount_aud.toLocaleString()}` : 'no'}`,
      );
      console.log(`  escalated      ${o.escalated ? `yes — ${o.escalation_reason}` : 'no'}`);
      console.log(`\n  \x1b[2m${o.reasoning}\x1b[0m`);
    }

    console.log(
      `\n\x1b[2m${result.iterations} turns · ${result.toolCalls.length} tool calls · ` +
        `${result.usage.input_tokens.toLocaleString()} in / ` +
        `${result.usage.output_tokens.toLocaleString()} out · ${seconds}s\x1b[0m`,
    );
    console.log(`\x1b[2mtools: ${result.toolCalls.map((t) => t.name).join(' → ')}\x1b[0m`);

    // Assertions, so a single run tells you whether it was right.
    console.log(`\n\x1b[1m--- graded ---\x1b[0m`);
    if (result.outcome) {
      for (const a of scenario.assertions) {
        const passed = a.check(result.outcome);
        console.log(
          passed ? `  \x1b[32m✓\x1b[0m ${a.describe}` : `  \x1b[31m✗ ${a.describe}\x1b[0m`,
        );
      }
    } else {
      console.log('  \x1b[31mnot gradeable — no decision recorded\x1b[0m');
    }
    console.log();
  } finally {
    store.close();
  }
}

main().catch((e) => {
  console.error('\n\x1b[31mRun failed:\x1b[0m', e instanceof Error ? e.message : e);
  process.exit(1);
});
