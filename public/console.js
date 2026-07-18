/*
 * Console client. Loads the inbound queue, streams a triage run over SSE, and
 * renders the agent's investigation live plus the final disposition docket.
 * Plain DOM — no framework, in keeping with the rest of the project.
 */

const $ = (sel) => document.querySelector(sel);
const el = (tag, cls, text) => {
  const n = document.createElement(tag);
  if (cls) n.className = cls;
  if (text != null) n.textContent = text;
  return n;
};

let scenarios = [];
let selected = null;
let running = false;
let source = null;

// ---- masthead clock ----
setInterval(() => {
  $('#clock').textContent = new Date().toLocaleTimeString('en-AU', { hour12: false });
}, 1000);

// ---- load the queue ----
async function loadQueue() {
  scenarios = await fetch('/api/scenarios').then((r) => r.json());
  $('#queue-count').textContent = String(scenarios.length).padStart(2, '0');
  const list = $('#queue-list');
  list.innerHTML = '';
  for (const s of scenarios) {
    const item = el('li', 'queue__item');
    item.dataset.id = s.id;
    const row = el('div', 'queue__row');
    row.append(el('span', 'queue__carrier', `${s.id} · ${s.source}`));
    row.append(el('span', 'queue__tag', 'inbound'));
    const preview = el('div', 'queue__preview', firstLine(s.raw));
    item.append(row, preview);
    item.addEventListener('click', () => select(s.id));
    list.append(item);
  }
}

function firstLine(raw) {
  return (
    raw
      .split('\n')
      .map((l) => l.trim())
      .find((l) => l.length > 0) ?? ''
  );
}

// ---- select a notification ----
function select(id) {
  if (running) return;
  selected = scenarios.find((s) => s.id === id);
  document
    .querySelectorAll('.queue__item')
    .forEach((n) => n.classList.toggle('queue__item--active', n.dataset.id === id));

  $('#wire-source').textContent = `${selected.source} · ${fmtTime(selected.received_at)}`;
  const body = $('#wire-body');
  body.classList.remove('wire__body--empty');
  body.textContent = selected.raw;

  const tests = $('#wire-tests');
  tests.innerHTML = '';
  tests.append(el('strong', null, 'Tests: '));
  tests.append(document.createTextNode(firstLine(selected.tests)));

  resetLog();
  resetDocket();
  $('#run-btn').disabled = false;
}

// ---- run triage ----
$('#run-btn').addEventListener('click', () => {
  if (!selected || running) return;
  startRun(selected.id);
});

function startRun(id) {
  running = true;
  $('#run-btn').disabled = true;
  $('#run-btn').textContent = 'Triaging…';
  setBusy(true);
  resetLog();
  resetDocket();

  const log = $('#log');
  log.innerHTML = '';
  let lastEntry = null;

  source = new EventSource(`/api/run?scenario=${encodeURIComponent(id)}`);

  source.onmessage = (ev) => {
    const e = JSON.parse(ev.data);
    switch (e.type) {
      case 'started':
        $('#log-status').textContent = 'triaging';
        break;

      case 'thinking':
        lastEntry = appendEntry(log, 'thinking', '◦', e.text);
        break;

      case 'text':
        lastEntry = appendEntry(log, 'text', '▸', e.text);
        break;

      case 'tool_call': {
        const glyph = e.kind === 'action' ? '▪' : '◦';
        const entry = el('div', `entry entry--${e.kind}`);
        entry.append(el('span', 'entry__glyph', glyph));
        entry.append(el('span', 'entry__tool', e.name));
        const detail = summariseInput(e.name, e.input);
        if (detail) {
          entry.append(document.createTextNode('  '));
          entry.append(el('span', 'entry__detail', detail));
        }
        log.append(entry);
        lastEntry = entry;
        scroll(log);
        break;
      }

      case 'tool_result': {
        const r = el('div', `entry__result ${e.ok ? 'entry__result--ok' : 'entry__result--err'}`);
        r.textContent = e.summary;
        log.append(r);
        scroll(log);
        break;
      }

      case 'nudge':
        appendEntry(
          log,
          'nudge',
          '!',
          'Ended without a decision while running autonomously — prompting it to escalate and record.',
        );
        break;

      case 'decision':
        renderDocket(e.outcome);
        break;

      case 'done':
        finishRun(e);
        break;

      case 'error':
        appendEntry(log, 'error', '×', `Run failed: ${e.message}`);
        finishRun(null);
        break;
    }
  };

  source.onerror = () => {
    // EventSource fires onerror on normal stream close too; only act if still running.
    if (running) finishRun(null);
  };
}

function finishRun(done) {
  if (source) {
    source.close();
    source = null;
  }
  running = false;
  setBusy(false);
  $('#run-btn').disabled = false;
  $('#run-btn').textContent = 'Run Triage';
  if (done && done.stoppedBecause) {
    const secs = '';
    $('#log-status').textContent =
      done.stoppedBecause === 'recorded' ? 'complete' : done.stoppedBecause.replace('_', ' ');
  } else {
    $('#log-status').textContent = 'halted';
  }
}

// ---- render helpers ----
function appendEntry(log, kind, glyph, text) {
  const entry = el('div', `entry entry--${kind}`);
  entry.append(el('span', 'entry__glyph', glyph));
  entry.append(document.createTextNode(text));
  log.append(entry);
  scroll(log);
  return entry;
}

function renderDocket(o) {
  const d = $('#docket');
  d.classList.remove('docket--empty');
  d.innerHTML = '';

  const banner = el(
    'div',
    `docket__banner ${o.escalated ? 'docket__banner--escalated' : 'docket__banner--resolved'}`,
    o.escalated ? '⚑ Escalated to human' : '✓ Resolved autonomously',
  );
  d.append(banner);

  d.append(field('Consignment', o.consignment_id, 'field__value--consignment'));

  // exception types as chips
  const exField = el('div', 'field');
  exField.append(el('div', 'field__label', 'Exception'));
  const exWrap = el('div');
  for (const t of o.exception_types) exWrap.append(el('span', 'chip', t.replace('_', ' ')));
  exField.append(exWrap);
  d.append(exField);

  // fault chip
  const faultField = el('div', 'field');
  faultField.append(el('div', 'field__label', 'Fault'));
  const faultWrap = el('div');
  faultWrap.append(el('span', `chip chip--fault-${o.fault}`, o.fault));
  faultField.append(faultWrap);
  d.append(faultField);

  // customer remedies as line items
  const remField = el('div', 'field');
  remField.append(el('div', 'field__label', 'Customer remedy'));
  for (const r of o.customer_remedies) {
    const line = el('div', 'remedy');
    const left = el('div');
    left.append(el('div', 'remedy__kind', r.remedy.replace('_', ' ')));
    if (r.basis) left.append(el('div', 'remedy__basis', r.basis));
    line.append(left);
    line.append(
      el(
        'div',
        `remedy__amount ${r.cost_aud > 0 ? '' : 'remedy__amount--zero'}`,
        money(r.cost_aud),
      ),
    );
    remField.append(line);
  }
  d.append(remField);

  // carrier claim
  const claim = el('div', 'money-row');
  claim.append(el('div', 'money-row__label', 'Carrier claim'));
  claim.append(
    el(
      'div',
      `money-row__value ${o.carrier_claim ? 'money-row__value--claim' : 'money-row__value--none'}`,
      o.carrier_claim ? money(o.claim_amount_aud) : 'none',
    ),
  );
  d.append(claim);

  // reasoning
  const reason = el('div', 'reasoning');
  reason.append(el('div', 'reasoning__label', 'Reasoning'));
  reason.append(document.createTextNode(o.reasoning));
  d.append(reason);

  // reflect status back onto the queue tag
  const tag = document.querySelector(`.queue__item[data-id="${selected.id}"] .queue__tag`);
  if (tag) {
    tag.textContent = o.escalated ? 'escalated' : 'resolved';
    tag.className = `queue__tag ${o.escalated ? 'queue__tag--escalated' : 'queue__tag--resolved'}`;
  }
}

function field(label, value, valueCls) {
  const f = el('div', 'field');
  f.append(el('div', 'field__label', label));
  f.append(el('div', `field__value ${valueCls ?? ''}`, value));
  return f;
}

// ---- small formatters ----
function money(n) {
  return '$' + Number(n || 0).toLocaleString('en-AU');
}
function fmtTime(iso) {
  try {
    return new Date(iso).toLocaleString('en-AU', {
      day: '2-digit',
      month: 'short',
      hour: '2-digit',
      minute: '2-digit',
      hour12: false,
    });
  } catch {
    return iso;
  }
}
function scroll(node) {
  node.scrollTop = node.scrollHeight;
}
function setBusy(busy) {
  $('#agent-status').textContent = busy ? 'TRIAGING' : 'AGENT ONLINE';
  const lamp = document.querySelector('.masthead .lamp');
  lamp.classList.toggle('lamp--busy', busy);
}
function resetLog() {
  $('#log').innerHTML =
    '<div class="log__idle">Investigation trace will appear here as the agent works.</div>';
  $('#log-status').textContent = '';
}
function resetDocket() {
  const d = $('#docket');
  d.className = 'docket docket--empty';
  d.textContent = 'Awaiting a recorded decision.';
}

// Show the key inputs inline on a tool call, so the ledger reads without expanding.
function summariseInput(name, input) {
  if (!input || typeof input !== 'object') return '';
  const i = input;
  switch (name) {
    case 'lookup_consignment':
    case 'get_prior_actions':
      return i.consignment_id ?? '';
    case 'get_customer':
      return i.customer_id ?? '';
    case 'get_sla':
      return i.sla_id ?? '';
    case 'get_carrier_performance':
    case 'get_carrier_claim_history':
      return i.carrier ?? '';
    case 'issue_credit':
      return money(i.amount_aud);
    case 'create_reship':
      return `${i.pallets ?? '?'} plt`;
    case 'open_carrier_claim':
      return `${(i.exception_type ?? '').replace('_', ' ')} · ${money(i.amount_aud)}`;
    case 'notify_customer':
      return i.consignment_id ?? '';
    case 'escalate_to_human':
      return i.consignment_id ?? '(unidentified)';
    default:
      return '';
  }
}

loadQueue();
