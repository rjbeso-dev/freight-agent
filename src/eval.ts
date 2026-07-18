/**
 * The eval harness.
 *
 * This is the part almost nobody building agents actually has, and it is the
 * difference between "it worked when I tried it" and knowing whether it works.
 * Every scenario asserts specific, defensible facts about the decision. The
 * score is the headline number, but the per-assertion failures are the useful
 * output — they tell you which judgement broke.
 *
 *   npm run eval
 *   npm run eval -- --repeat 3   (run each scenario N times to see variance)
 *
 * Scenarios run sequentially and share one store, so the idempotency check at
 * the end sees real accumulated state.
 */

import 'dotenv/config';
import { rmSync } from 'node:fs';
import { runAgent } from './agent.js';
import { SCENARIOS, type Scenario } from './scenarios/index.js';
import { Store } from './store.js';
import type { ExceptionOutcome } from './types.js';

const DB_PATH = '.data/eval.db';

interface ScenarioResult {
  scenario: Scenario;
  outcome: ExceptionOutcome | null;
  passed: number;
  total: number;
  failures: string[];
  toolCalls: string[];
  usage: { input_tokens: number; output_tokens: number };
  seconds: number;
  error?: string;
}

async function runOne(scenario: Scenario, store: Store): Promise<ScenarioResult> {
  const started = Date.now();
  const base = {
    scenario,
    toolCalls: [] as string[],
    usage: { input_tokens: 0, output_tokens: 0 },
  };

  try {
    const result = await runAgent(scenario.notification, { store, now: scenario.now });
    const seconds = (Date.now() - started) / 1000;

    if (!result.outcome) {
      return {
        ...base,
        outcome: null,
        passed: 0,
        total: scenario.assertions.length,
        failures: [`no decision recorded (stopped: ${result.stoppedBecause})`],
        toolCalls: result.toolCalls.map((t) => t.name),
        usage: result.usage,
        seconds,
      };
    }

    const failures = scenario.assertions
      .filter((a) => !a.check(result.outcome!))
      .map((a) => a.describe);

    return {
      ...base,
      outcome: result.outcome,
      passed: scenario.assertions.length - failures.length,
      total: scenario.assertions.length,
      failures,
      toolCalls: result.toolCalls.map((t) => t.name),
      usage: result.usage,
      seconds,
    };
  } catch (e) {
    return {
      ...base,
      outcome: null,
      passed: 0,
      total: scenario.assertions.length,
      failures: ['run threw'],
      seconds: (Date.now() - started) / 1000,
      error: e instanceof Error ? e.message : String(e),
    };
  }
}

/**
 * Re-runs a scenario the agent has already handled and asserts that no second
 * claim was opened. This is the state test: an agent with no memory would
 * happily lodge a duplicate, and carriers reject duplicates.
 */
async function idempotencyCheck(store: Store): Promise<{ passed: boolean; detail: string }> {
  const s5 = SCENARIOS.find((s) => s.id === 'S5');
  if (!s5) return { passed: false, detail: 'S5 not found' };

  const before = store.findOpenClaimByConsignment('CON-88431');
  if (!before) {
    return {
      passed: false,
      detail: 'no claim was open on CON-88431 after S5, so there is nothing to duplicate',
    };
  }

  await runAgent(s5.notification, { store, now: s5.now });
  const after = store.findOpenClaimByConsignment('CON-88431');

  const passed = after?.claim_id === before.claim_id;
  return {
    passed,
    detail: passed
      ? `same claim ${before.claim_id} reused on re-run — no duplicate lodged`
      : `duplicate claim created: ${before.claim_id} → ${after?.claim_id}`,
  };
}

async function main() {
  const args = process.argv.slice(2);
  const repeatIdx = args.indexOf('--repeat');
  const repeat = repeatIdx >= 0 ? Number(args[repeatIdx + 1] ?? 1) : 1;

  rmSync(DB_PATH, { force: true });
  const store = new Store(DB_PATH);
  const started = Date.now();

  console.log(
    `\n\x1b[1mFreight exception agent — eval\x1b[0m` +
      `\n\x1b[2m${SCENARIOS.length} scenarios` +
      `${repeat > 1 ? ` × ${repeat} runs` : ''} · model ${process.env.FREIGHT_AGENT_MODEL ?? 'claude-opus-4-8'}\x1b[0m\n`,
  );

  const all: ScenarioResult[] = [];

  for (let run = 1; run <= repeat; run++) {
    if (repeat > 1) console.log(`\x1b[1mRun ${run}/${repeat}\x1b[0m`);

    for (const scenario of SCENARIOS) {
      const r = await runOne(scenario, store);
      all.push(r);

      const allPassed = r.passed === r.total;
      const badge = allPassed ? '\x1b[32m PASS \x1b[0m' : '\x1b[31m FAIL \x1b[0m';
      console.log(
        `${badge} ${r.scenario.id}  ${r.scenario.name}  ` +
          `\x1b[2m${r.passed}/${r.total} · ${r.seconds.toFixed(1)}s · ${r.toolCalls.length} tools\x1b[0m`,
      );

      for (const f of r.failures) console.log(`         \x1b[31m✗ ${f}\x1b[0m`);
      if (r.error) console.log(`         \x1b[31m${r.error}\x1b[0m`);
    }
    console.log();
  }

  // The state test runs last, on the accumulated store.
  const idem = await idempotencyCheck(store);
  console.log(
    `${idem.passed ? '\x1b[32m PASS \x1b[0m' : '\x1b[31m FAIL \x1b[0m'} ` +
      `IDEM  Re-running a handled exception does not duplicate the claim`,
  );
  console.log(`         \x1b[2m${idem.detail}\x1b[0m\n`);

  const passedAssertions = all.reduce((n, r) => n + r.passed, 0);
  const totalAssertions = all.reduce((n, r) => n + r.total, 0);
  const cleanScenarios = all.filter((r) => r.passed === r.total).length;
  const inTokens = all.reduce((n, r) => n + r.usage.input_tokens, 0);
  const outTokens = all.reduce((n, r) => n + r.usage.output_tokens, 0);
  const seconds = (Date.now() - started) / 1000;

  // Opus 4.8 list pricing. Rough — it ignores cache reads, which only help.
  const cost = (inTokens / 1_000_000) * 5 + (outTokens / 1_000_000) * 25;

  console.log('\x1b[1m--- score ---\x1b[0m');
  console.log(
    `  assertions   ${passedAssertions}/${totalAssertions} ` +
      `(${((passedAssertions / totalAssertions) * 100).toFixed(0)}%)`,
  );
  console.log(`  scenarios    ${cleanScenarios}/${all.length} fully clean`);
  console.log(`  state test   ${idem.passed ? 'pass' : 'fail'}`);
  console.log(
    `  \x1b[2mtokens       ${inTokens.toLocaleString()} in / ${outTokens.toLocaleString()} out ` +
      `≈ $${cost.toFixed(2)} US\x1b[0m`,
  );
  console.log(`  \x1b[2mwall clock   ${seconds.toFixed(0)}s\x1b[0m\n`);

  store.close();

  const green = passedAssertions === totalAssertions && idem.passed;
  process.exit(green ? 0 : 1);
}

main().catch((e) => {
  console.error('\n\x1b[31mEval failed:\x1b[0m', e instanceof Error ? e.message : e);
  process.exit(1);
});
