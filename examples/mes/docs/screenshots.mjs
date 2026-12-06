#!/usr/bin/env node
// examples/mes/docs/screenshots — regenerate the two README screenshots from the current code, so they cannot drift from the
//  messages and screens they show. Runs the reference host in memory (calendar pinned, demo model), drives a headless Chrome over
//  the DevTools protocol (Node's built-in WebSocket, no extra dependency) and writes docs/prd-010-work-orders.png and
//  docs/sys-900-records.png. Needs the built web app (npm run mes:web:build) and a Chrome or chrome-headless-shell binary (CHROME=path).
//  usage: CHROME=/path/to/chrome-headless-shell node --no-warnings=ExperimentalWarning examples/mes/docs/screenshots.mjs
import { spawn } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { setTimeout as sleep } from 'node:timers/promises';
import { createHost } from '../host/server.mjs';
import { pickModel } from '../host/agent.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const chrome = process.env.CHROME;
if (!chrome || !existsSync(chrome)) { console.error('set CHROME to a Chrome or chrome-headless-shell binary'); process.exit(2); }
if (!existsSync(join(HERE, '..', 'host', 'web', 'dist', 'index.html'))) { console.error('build the web app first: npm run mes:web:build'); process.exit(2); }

const h = createHost({ today: '2026-12-02', scale: 'full', model: pickModel({ MES_MODEL: 'demo' }) });
const base = `http://127.0.0.1:${await h.listen(0)}`;
const profile = mkdtempSync(join(tmpdir(), 'mes-shot-'));
const browser = spawn(chrome, ['--headless', '--no-sandbox', '--disable-gpu', '--hide-scrollbars', '--remote-debugging-port=0', `--user-data-dir=${profile}`, '--window-size=1440,900', 'about:blank'], { stdio: 'ignore' });

try {
  let port; for (let i = 0; i < 100 && !port; i++) { try { port = readFileSync(join(profile, 'DevToolsActivePort'), 'utf8').split('\n')[0]; } catch { await sleep(100); } }
  if (!port) throw new Error('Chrome did not start');
  const target = await (await fetch(`http://127.0.0.1:${port}/json/new?about:blank`, { method: 'PUT' })).json();
  const ws = new WebSocket(target.webSocketDebuggerUrl); await new Promise((ok, ko) => { ws.onopen = ok; ws.onerror = ko; });
  let seq = 0; const waiting = new Map();
  ws.onmessage = (m) => { const d = JSON.parse(m.data); if (d.id && waiting.has(d.id)) { waiting.get(d.id)(d); waiting.delete(d.id); } };
  const cdp = (method, params = {}) => new Promise((ok, ko) => { const id = ++seq; waiting.set(id, (d) => (d.error ? ko(new Error(`${method}: ${d.error.message}`)) : ok(d.result))); ws.send(JSON.stringify({ id, method, params })); });
  const js = async (expression) => (await cdp('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true })).result?.value;
  const until = async (expression, what) => { for (let i = 0; i < 100; i++) { if (await js(expression)) return; await sleep(100); } throw new Error(`timed out waiting for ${what}`); };
  const shot = async (file) => { const { data } = await cdp('Page.captureScreenshot', { format: 'png' }); writeFileSync(join(HERE, file), Buffer.from(data, 'base64')); console.log(`wrote docs/${file}`); };
  // React keeps its own value for a controlled input: set it through the native setter, then fire the input event it listens to
  const ask = (text) => js(`(() => { const i = document.querySelector('aside input'); Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(i, ${JSON.stringify(text)}); i.dispatchEvent(new Event('input', { bubbles: true })); i.form.requestSubmit(); })()`);

  await cdp('Page.enable'); await cdp('Runtime.enable');
  await cdp('Emulation.setDeviceMetricsOverride', { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false });

  // 1 · PRD-010 with the copilot: a refusal by the gate and a confirmation card, side by side
  await cdp('Page.navigate', { url: `${base}/#PRD-010` }); await until(`!!document.querySelector('aside input')`, 'the copilot panel');
  await ask('Cancel WO-311 on L2, reason: duplicate'); await until(`document.querySelectorAll('aside .rounded-lg').length >= 1 && !document.body.innerText.includes('…')`, 'the refusal'); await sleep(800);
  await ask('Raise WO-240 to 1050'); await until(`!!document.querySelector('aside button') && document.body.innerText.includes('Confirm and run')`, 'the confirmation card'); await sleep(800);
  await js(`(() => { const s = document.querySelector('aside .overflow-auto'); s.scrollTop = s.scrollHeight; })()`); await sleep(300);
  await shot('prd-010-work-orders.png');

  // 2 · SYS-900 after the rest of the five-minute story, so every kind of record is on screen
  const send = (request) => fetch(`${base}/api/agent`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ request, context: { line: 'L1' } }) }).then((r) => r.json());
  await send("Show today's work orders on L1");
  const raise = await send('Raise WO-240 to 1050');
  await fetch(`${base}/api/execute`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ name: raise.pendingAction.name, input: raise.pendingAction.input, proposalId: raise.pendingAction.proposalId }) });
  await send('Release held lot LOT-0917'); await send('What does SOP-99 say about skipping the leak test?');
  // the records screen is wide: close the copilot panel (top-bar toggle) so the reason columns are readable
  await js(`[...document.querySelectorAll('header button')].find((b) => b.textContent.trim() === 'Copilot')?.click()`);
  await cdp('Page.navigate', { url: `${base}/#SYS-900` }); await until(`document.querySelectorAll('tbody tr').length > 3`, 'the records'); await sleep(800);
  await js(`[...document.querySelectorAll('button')].find((b) => b.textContent.trim() === 'Run')?.click()`); await until(`document.body.innerText.includes('would flip')`, 're-judgement'); await sleep(400);
  await shot('sys-900-records.png');
  ws.close();
} finally {
  // wait for Chrome to exit before removing its profile: it keeps writing into it while shutting down
  const exited = new Promise((ok) => browser.once('exit', ok)); browser.kill(); await Promise.race([exited, sleep(5000)]);
  await h.close(); rmSync(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
}
