/**
 * The stopwatch for the Work view and the page's load: the real server against the rig's fake forge with a busy repo's work (test/fixtures/big/forge.js `BUSY`) and every answer of the forge
 * held back (150 ms, as a real one takes), and the real page in headless Chromium. Needs Playwright and Chromium for the page's half; without them only the server's is measured.
 *
 *   npm run bench                          a table
 *   npm run bench -- --json out.json       and the numbers in a file
 *   npm run bench -- --delay 80 --port 3950 --root <another checkout>    the same bench on another checkout's server and page (before and after)
 *
 * What it measures, in milliseconds:
 *   load cold, load again            from the address to the map on the page: a browser that has never been there, and the next load
 *   load cold far, load again far    the same with 50 ms of network each way of a request (a server that is not on this machine)
 *   server cold      the first read of the work graph a server ever makes, its database empty
 *   server restart   the first read after a restart, the last answer more than a minute old
 *   server stale     a read when the last answer is more than a minute old, the server warm
 *   server fresh     a read within the minute
 *   page first       from the click on Work to the first row of the Inbox: a browser that never opened it, the server as after a restart
 *   page again       the same in a page loaded again
 *   page back        the same after going to the map and back
 *   row              from a click on a row to its detail in the node panel and the next frame
 *   graph            from the Graph button to the next frame drawn
 */
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { createHash } from 'node:crypto';
import { fileURLToPath, pathToFileURL } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const arg = (name, otherwise = null) => (process.argv.includes(name) ? process.argv[process.argv.indexOf(name) + 1] : otherwise);
const ROOT = path.resolve(arg('--root', path.join(HERE, '..', '..')));
const PORT = Number(arg('--port', 3950));
const DELAY = Number(arg('--delay', 150));
const BASE = `http://127.0.0.1:${PORT}`;
const FORGE = `http://127.0.0.1:${PORT + 1}`;
const DIR = path.join(os.tmpdir(), `cornfield-bench-${PORT}`);
const DATA = path.join(os.tmpdir(), `cornfield-big-data-${createHash('sha256').update(DIR).digest('hex').slice(0, 12)}`);
const GRAPH = '/api/forge/work-graph';

async function playwright() {
  for (const t of ['playwright', pathToFileURL('/opt/node-tools/node_modules/playwright/index.mjs').href]) { try { return await import(t); } catch { /* next */ } }
  return null;
}
function start() {
  const child = spawn(process.execPath, [path.join(ROOT, 'test/fixtures/big/serve.js'), '--forge', '--busy', '--port', String(PORT), '--forge-port', String(PORT + 1), '--forge-delay', String(DELAY), '--dir', DIR], { stdio: ['ignore', 'pipe', 'pipe'] });
  return new Promise((resolve, reject) => {
    let out = '';
    const see = (d) => { out += d; if (out.includes('Ctrl-C stops it')) resolve({ stop: () => new Promise((done) => { child.once('exit', done); child.kill('SIGTERM'); }) }); };
    child.stdout.on('data', see); child.stderr.on('data', see);
    child.on('exit', (code) => reject(new Error(`the rig exited (${code}):\n${out}`)));
  });
}
/** Every kept answer made `ms` older, as if that long had passed */
function age(ms) {
  const db = new DatabaseSync(path.join(DATA, 'cornfield.db'));
  try {
    const set = db.prepare('UPDATE forge_cache SET fetched_at = ? WHERE key = ?');
    for (const r of db.prepare('SELECT key, fetched_at FROM forge_cache').all()) set.run(new Date(Date.parse(r.fetched_at) - ms).toISOString(), r.key);
  } finally { db.close(); }
}
/** Signs in as the rig's maintainer, by the redirects a browser follows; the cookies as a header */
async function signIn() {
  const jar = new Map();
  let at = `${BASE}/auth/start`;
  for (let i = 0; i < 6 && at; i++) {
    const res = await fetch(at, { redirect: 'manual', headers: at.startsWith(BASE) ? { cookie: [...jar].map(([k, v]) => `${k}=${v}`).join('; ') } : {} });
    for (const c of res.headers.getSetCookie()) { const [k, ...v] = c.split(';')[0].split('='); jar.set(k, v.join('=')); }
    at = res.headers.get('location') ? new URL(res.headers.get('location'), at).href : null;
  }
  return [...jar].map(([k, v]) => `${k}=${v}`).join('; ');
}
const calls = async () => (await (await fetch(`${FORGE}/__rig/requests`)).json()).count;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
/** Waits until the forge has not been asked anything for a second: a refresh behind an answer has ended, so the next measure is its own */
async function quiet() { for (let was = -1, n = await calls(); n !== was;) { was = n; await sleep(1000); n = await calls(); } }

const out = {};
const note = (name, ms, more = {}) => { out[name] = { ms: Math.round(ms * 10) / 10, ...more }; console.log(`${name.padEnd(16)} ${String(out[name].ms).padStart(8)} ms${more.calls != null ? `   ${more.calls} forge calls` : ''}${more.nodes != null ? `, ${more.nodes} nodes` : ''}`); };
const median = (xs) => [...xs].sort((a, b) => a - b)[Math.floor(xs.length / 2)];

async function read(name, cookie) {
  const before = await calls();
  const t0 = performance.now();
  const res = await fetch(BASE + GRAPH, { headers: { cookie } });
  const body = await res.json();
  const ms = performance.now() - t0;
  if (!body.ok) throw new Error(`${name}: ${body.error}`);
  const during = await calls() - before;
  note(name, ms, { calls: during, nodes: body.nodes.length });
  await quiet();
}

fs.rmSync(DATA, { recursive: true, force: true });
let rig = await start();
try {
  let cookie = await signIn();
  await read('server cold', cookie);
  await read('server fresh', cookie);
  age(120_000);
  await read('server stale', cookie);
  const restart = async () => { await rig.stop(); age(120_000); rig = await start(); cookie = await signIn(); };
  await restart();
  await read('server restart', cookie);

  const pw = await playwright();
  if (!pw) console.log('Playwright is not installed: the page is not measured');
  else {
    const browser = await pw.chromium.launch({ args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'] });
    try {
      // The Layers menu's rows are drawn from the map, so the first of them says the map is in
      for (const [far, latency] of [['', 0], [' far', 50]]) {
        const cold = [];
        const again = [];
        for (let i = 0; i < 5; i++) {
          const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, reducedMotion: 'reduce' });
          const page = await context.newPage();
          await page.goto(`${BASE}/auth/start`); // signed in; what this load kept is dropped below
          const cdp = await context.newCDPSession(page);
          await cdp.send('Network.clearBrowserCache');
          await cdp.send('Network.emulateNetworkConditions', { offline: false, latency, downloadThroughput: -1, uploadThroughput: -1 });
          await page.addInitScript(() => { const look = () => { if (document.querySelector('#layer-toggles-container [data-corn="row"]')) requestAnimationFrame(() => { window.benchLoaded = performance.now(); }); else setTimeout(look, 2); }; look(); });
          for (const times of [cold, again]) { await page.goto(`${BASE}/`); await page.waitForFunction(() => window.benchLoaded); times.push(await page.evaluate(() => window.benchLoaded)); }
          await context.close();
        }
        note(`load cold${far}`, median(cold));
        note(`load again${far}`, median(again));
      }
      await restart();
      const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, reducedMotion: 'reduce' });
      const page = await context.newPage();
      // The page's own clock: from the press on `press` until `ready` finds what is waited for, then the next frame
      const timed = (press, ready) => page.evaluate(([p, r]) => new Promise((resolve, reject) => {
        const t0 = performance.now();
        document.querySelector(p).click();
        const look = () => { if (document.querySelector(r)) { requestAnimationFrame(() => setTimeout(() => resolve(performance.now() - t0), 0)); return; } if (performance.now() - t0 > 60_000) reject(new Error(`no ${r}`)); else setTimeout(look, 1); };
        look();
      }), [press, ready]);
      const ROW = '[data-corn="inbox"]:not([hidden]) [data-corn="row"]';
      const open = () => timed('#preset-work-btn', ROW);
      const ready = async () => { await page.waitForSelector('#preset-work-btn:not([hidden])'); await sleep(1500); }; // a person looks at the map first
      await page.goto(`${BASE}/auth/start`);
      await ready();
      note('page first', await open());
      await quiet();
      await page.goto(`${BASE}/`);
      await ready();
      age(120_000);
      note('page again', await open());
      await quiet();
      const back = [];
      for (let i = 0; i < 5; i++) { await page.click('#preset-map-btn'); await sleep(300); back.push(await open()); await sleep(300); }
      note('page back', median(back));
      const ids = await page.$$eval('[data-corn="inbox"] [data-corn="row"]', (els) => els.slice(0, 12).map((e) => e.dataset.id));
      const rows = [];
      for (const id of ids) { rows.push(await timed(`[data-corn="row"][data-id="${id}"] [data-inbox-open]`, `[data-corn="row"][data-id="${id}"].is-selected`)); await sleep(150); }
      note('row', median(rows));
      const graph = [];
      for (let i = 0; i < 5; i++) { graph.push(await timed('[data-work-as="graph"]', '[data-work-as="graph"][aria-pressed="true"]')); await sleep(300); await page.click('[data-work-as="inbox"]'); await sleep(200); }
      note('graph', median(graph));
    } finally { await browser.close(); }
  }
} finally { await rig.stop(); }
const file = arg('--json');
if (file) fs.writeFileSync(file, `${JSON.stringify({ delay: DELAY, node: process.version, ...out }, null, 2)}\n`);
