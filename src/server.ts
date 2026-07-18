/**
 * The exceptions-desk console — a small local server that runs the real agent
 * and streams its work to the browser.
 *
 * No framework. Two things only: it serves one hand-built page, and it exposes
 * an SSE endpoint that runs runAgent() and forwards every AgentEvent as it
 * happens. The agent code is untouched — the UI is a viewer, not a rewrite.
 *
 *   npm run ui   →   http://localhost:4319
 */

import 'dotenv/config';
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { rmSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { runAgent } from './agent.js';
import { SCENARIOS } from './scenarios/index.js';
import { Store } from './store.js';

const PORT = Number(process.env.PORT ?? 4319);
const PUBLIC_DIR = join(dirname(fileURLToPath(import.meta.url)), '..', 'public');
const DB_PATH = '.data/console.db';

// Start each console session from a clean slate, so a fresh launch shows actions
// firing live rather than "already actioned". Re-running the SAME scenario within
// a session still demonstrates idempotency — the state accumulates during the run.
rmSync(DB_PATH, { force: true });

const MIME: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.svg': 'image/svg+xml',
};

const server = createServer(async (req, res) => {
  const url = new URL(req.url ?? '/', `http://localhost:${PORT}`);

  // --- The scenario catalogue, so the front end can list the inbound queue ---
  if (url.pathname === '/api/scenarios') {
    const payload = SCENARIOS.map((s) => ({
      id: s.id,
      name: s.name,
      tests: s.tests,
      source: s.notification.source,
      received_at: s.notification.received_at,
      raw: s.notification.raw,
    }));
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify(payload));
    return;
  }

  // --- Run the agent and stream events over SSE ---
  if (url.pathname === '/api/run') {
    const id = url.searchParams.get('scenario');
    const scenario = SCENARIOS.find((s) => s.id === id);
    if (!scenario) {
      res.writeHead(404, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ error: `Unknown scenario "${id}"` }));
      return;
    }

    res.writeHead(200, {
      'content-type': 'text/event-stream',
      'cache-control': 'no-cache',
      connection: 'keep-alive',
    });

    const send = (event: unknown) => res.write(`data: ${JSON.stringify(event)}\n\n`);
    const store = new Store(DB_PATH);

    try {
      send({ type: 'started', scenario: { id: scenario.id, name: scenario.name } });
      await runAgent(
        scenario.notification,
        { store, now: scenario.now },
        { onEvent: (e) => send(e) },
      );
    } catch (e) {
      send({ type: 'error', message: e instanceof Error ? e.message : String(e) });
    } finally {
      store.close();
      res.end();
    }
    return;
  }

  // --- Static files ---
  const path = url.pathname === '/' ? '/index.html' : url.pathname;
  try {
    const file = await readFile(join(PUBLIC_DIR, path));
    const ext = path.slice(path.lastIndexOf('.'));
    res.writeHead(200, { 'content-type': MIME[ext] ?? 'application/octet-stream' });
    res.end(file);
  } catch {
    res.writeHead(404, { 'content-type': 'text/plain' });
    res.end('Not found');
  }
});

server.listen(PORT, () => {
  console.log(`\n  Exceptions-desk console → http://localhost:${PORT}\n`);
});
