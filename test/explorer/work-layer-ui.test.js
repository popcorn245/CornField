// @vitest-environment happy-dom
/**
 * The Work layer on the Map view and the Work view share one read (spec 0012 D4), through the page's own markup with a fake server behind `fetch`:
 * a poll never asks a slow forge twice at once, a read that replaces another keeps the node it was to select, a poll that fails is quiet on the map,
 * and the node panel open on a node shows its Open work when the layer comes on, without being chosen again.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
// @ts-expect-error plain JS modules, no declarations
import { state, pageInstance } from '../../explorer/state.js';
import * as render from '../../explorer/render.js';
// @ts-expect-error plain JS modules, no declarations
import { setMap } from '../../explorer/view.js';
// @ts-expect-error plain JS modules, no declarations
import { initForgePanel, resetForgePanelForTests, closeForge } from '../../explorer/forge-panel.js';
// @ts-expect-error plain JS modules, no declarations
import { initWorkView, resetWorkViewForTests, closeWork, followWorkAddress } from '../../explorer/work-view.js';
// @ts-expect-error plain JS modules, no declarations
import { initKeyboard, resetKeyboardForTests } from '../../explorer/keyboard.js';
// @ts-expect-error plain JS modules, no declarations
import { initSheets } from '../../explorer/sheets.js';
// @ts-expect-error plain JS modules, no declarations
import { closeDrawer, selectNode } from '../../explorer/panels.js';
// @ts-expect-error plain JS modules, no declarations
import { setLayer } from '../../explorer/engine/layers.js';
// @ts-expect-error plain JS modules, no declarations
import { resetConnectionForTests } from '../../explorer/connection.js';
// @ts-expect-error plain JS modules, no declarations
import { setStrings } from '../../explorer/strings.js';
import { explorerPage } from '../helpers.js';

const page = explorerPage({ pieces: ['map'] });
const body = /<body>([\s\S]*)<\/body>/.exec(page)[1].replace(/<script[\s\S]*?<\/script>/g, '');
const MAP = { nodes: [{ id: 'billing', type: 'service', x: 0, y: 0, r: 20, color: '#336699', label: 'billing', degree: 0 }, { id: 'auth', type: 'service', x: 300, y: 0, r: 20, color: '#336699', label: 'auth', degree: 0 }], edges: [] };
const GRAPH = {
  ok: true,
  nodes: [
    { id: 'pull:7', kind: 'pull', stage: 'build', title: 'Page the invoices', state: 'open', open: true, waiting: false, number: 7, updated: '2026-11-12T00:00:00Z', url: 'https://forge.example/pull/7' },
    { id: 'issue:3', kind: 'issue', stage: 'talk', title: 'Sign-in loops', state: 'open', open: true, waiting: false, number: 3, updated: '2026-11-11T00:00:00Z' },
  ],
  edges: [{ from: 'pull:7', to: 'billing', rel: 'changes' }, { from: 'issue:3', to: 'auth', rel: 'mentions' }],
  problems: [],
};
const $ = (id) => document.getElementById(id);
const POLL = 60_000;
let draws = 0; // calls made on the map's canvas

/** A fake server: the work graph answers at once, or is held until `release` (each held request in turn), or fails with `fail` */
function fakeServer() {
  const reads = [];
  const held = [];
  const opts = { hold: false, fail: null, answer: (_wait) => GRAPH };
  const asked = [];
  const json = (status, data) => ({ ok: status < 400, status, headers: new Headers(), json: async () => structuredClone(data) });
  vi.stubGlobal('fetch', vi.fn(async (url) => {
    const u = new URL(url, 'http://localhost');
    if (u.pathname !== '/api/forge/work-graph') return json(404, { ok: false, error: 'No such thing.', code: 'not-found' }); // the lists and a piece's detail: not what is tested here
    reads.push(Date.now());
    asked.push(u.search);
    if (opts.fail) return json(opts.fail, { ok: false, error: 'No.' });
    if (opts.hold) return new Promise((resolve) => held.push(() => resolve(json(200, opts.answer(u.searchParams.has('wait'))))));
    return json(200, opts.answer(u.searchParams.has('wait')));
  }));
  return { reads, asked, opts, release: () => held.splice(0).forEach((f) => f()), held };
}
const settle = async () => { for (let i = 0; i < 20; i++) await vi.advanceTimersByTimeAsync(0); };

function mount() {
  document.body.innerHTML = body;
  const ctx = new Proxy({}, { get: (_t, k) => (k === 'measureText' ? (t) => ({ width: t.length * 6 }) : () => { draws++; }), set: () => true });
  const canvas = $('graph-canvas');
  canvas.getContext = () => ctx;
  Object.defineProperty(canvas.parentElement, 'clientWidth', { value: 1000, configurable: true });
  Object.defineProperty(canvas.parentElement, 'clientHeight', { value: 700, configurable: true });
  Object.assign(state, { canvas, ctx, labelCanvas: null, proposal: null, view: 'orbit', selectedNode: null, scenario: null, searchQuery: '' });
  state.camera = { x: 500, y: 350, zoom: 1 };
  state.activeLayers['work-badges'] = false;
  state.work = null; // no answer from an earlier test
  render.resize();
  state.baseNodes = MAP.nodes.map((n) => ({ ...n }));
  state.baseEdges = MAP.edges;
  setMap(MAP.nodes.map((n) => ({ ...n })), MAP.edges);
  resetKeyboardForTests();
  initKeyboard();
  initSheets();
  resetForgePanelForTests(() => Date.parse('2026-11-12T12:00:00Z'));
  resetWorkViewForTests();
  initForgePanel({ forge: { type: 'github', url: 'https://github.com', repo: 'owner/name' }, signIn: { login: 'maintainer-one' } }, { clock: () => Date.parse('2026-11-12T12:00:00Z') });
  initWorkView({ offered: true });
}
const layer = (on) => setLayer(pageInstance(), 'work-badges', on);
const openWorkLinks = () => [...document.querySelectorAll('#spec-drawer [data-corn="work-links"] li')].map((li) => li.textContent.replace(/\s+/g, ' ').trim());

beforeEach(() => { vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] }); localStorage.clear(); history.replaceState(null, '', '/'); });
afterEach(() => { closeWork(); layer(false); closeForge({ restoreFocus: false }); if ($('spec-drawer')) closeDrawer(); resetConnectionForTests(); vi.unstubAllGlobals(); vi.useRealTimers(); document.body.innerHTML = ''; });

describe('one read and one poll (spec 0012 D4)', () => {
  it('asks nothing while the layer is off, reads once when it comes on, then once a minute, and stops when it goes off', async () => {
    const server = fakeServer();
    mount();
    await vi.advanceTimersByTimeAsync(3 * POLL);
    expect(server.reads).toHaveLength(0);
    layer(true);
    await settle();
    expect(server.reads).toHaveLength(1);
    expect(state.work.badges.get('billing').map((i) => i.tag)).toEqual(['PR #7']);
    await vi.advanceTimersByTimeAsync(2 * POLL);
    expect(server.reads).toHaveLength(3);
    layer(false);
    await vi.advanceTimersByTimeAsync(3 * POLL);
    expect(server.reads).toHaveLength(3);
  });

  it('never asks a slow forge twice at once: the minute\'s poll waits for the read on its way', async () => {
    const server = fakeServer();
    mount();
    layer(true);
    await settle();
    server.opts.hold = true;
    await vi.advanceTimersByTimeAsync(POLL); // the poll's read, held
    expect(server.reads).toHaveLength(2);
    await vi.advanceTimersByTimeAsync(3 * POLL); // the forge is slower than three polls
    expect(server.reads).toHaveLength(2);
    expect(server.held).toHaveLength(1);
    server.release();
    await settle();
    await vi.advanceTimersByTimeAsync(POLL);
    expect(server.reads).toHaveLength(3);
  });

  it('gives up a read that has had no answer for five minutes, and asks again', async () => {
    const server = fakeServer();
    mount();
    layer(true);
    await settle();
    server.opts.hold = true;
    await vi.advanceTimersByTimeAsync(POLL); // held, and never answered
    await vi.advanceTimersByTimeAsync(4 * POLL);
    expect(server.reads).toHaveLength(2);
    await vi.advanceTimersByTimeAsync(POLL);
    expect(server.reads).toHaveLength(3);
    server.opts.hold = false;
    server.release(); // the stalled one, late: its answer is dropped for the newer one's
    await settle();
    expect(state.work.status).toBe('ok');
  });

  it('keeps the node an open asked for when a refresh replaces its read', async () => {
    const server = fakeServer();
    mount();
    layer(true);
    await settle();
    server.opts.hold = true;
    pageInstance().emit('work:open', { id: 'pull:7' }); // a node panel's Open work link: the view opens, and reads
    await settle();
    expect(state.view).toBe('work');
    document.querySelector('.hx-work-bar [data-action="refresh-forge"], [data-action="refresh-forge"]')?.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    await settle();
    expect(server.held).toHaveLength(2); // the refresh's own read replaced the open's
    server.release();
    await settle();
    expect(state.selectedNode && state.selectedNode.id).toBe('pull:7');
  });

  it('is quiet on the map when the minute\'s poll fails: the badges stay, nothing is said, no card', async () => {
    const server = fakeServer();
    mount();
    layer(true);
    await settle();
    await vi.advanceTimersByTimeAsync(2000); // what the read said is said
    expect($('map-announcer').textContent).toBe('Work layer: 2 nodes have open work.');
    $('map-announcer').textContent = '';
    for (const status of [500, 401]) {
      server.opts.fail = status;
      await vi.advanceTimersByTimeAsync(POLL);
      await settle();
      expect(state.work.status).toBe('ok');
      expect(state.work.badges.size).toBe(2);
      expect($('map-announcer').textContent).toBe('');
    }
  });
});

describe('an old answer, the forge being read behind it (`refreshing`)', () => {
  const NEWER = { ...GRAPH, nodes: [...GRAPH.nodes, { id: 'issue:9', kind: 'issue', stage: 'talk', title: 'New since', state: 'open', open: true, waiting: false, number: 9, updated: '2026-11-12T10:00:00Z' }] };
  const old = { ...GRAPH, refreshing: true };
  const row = (id) => document.querySelector(`[data-corn="inbox"] [data-corn="row"][data-id="${id}"]`);
  const open = async (id = null) => { pageInstance().emit('work:open', { id }); await settle(); };

  it('is drawn at once, and the new one, waited for with `?wait=1`, takes its place', async () => {
    const server = fakeServer();
    let go;
    const arrived = new Promise((r) => { go = r; });
    const base = globalThis.fetch;
    vi.stubGlobal('fetch', vi.fn(async (url, init) => { if (String(url).includes('wait=1')) await arrived; return base(url, init); }));
    server.opts.answer = (wait) => (wait ? NEWER : old);
    mount();
    await open();
    expect(row('issue:3')).not.toBe(null);
    expect(row('issue:9')).toBe(null);
    expect(state.work.updating).toBe(true);
    go(undefined);
    await settle();
    expect(server.asked).toEqual(['', '?wait=1']);
    expect(row('issue:9')).not.toBe(null);
    expect(state.work.updating).toBe(false);
  });

  it('is left as drawn when the new one says the same', async () => {
    const server = fakeServer();
    server.opts.answer = (wait) => (wait ? GRAPH : old);
    mount();
    await open();
    const { nodes } = state.work;
    await vi.advanceTimersByTimeAsync(POLL);
    await settle();
    expect(server.asked).toEqual(['', '?wait=1', '', '?wait=1']);
    expect(state.work.nodes).toBe(nodes);
    expect(state.work.updating).toBe(false);
  });

  it('a piece of work the old answer does not have is looked for in the new one', async () => {
    const server = fakeServer();
    server.opts.answer = (wait) => (wait ? NEWER : old);
    mount();
    await open('issue:9');
    expect(state.selectedNode && state.selectedNode.id).toBe('issue:9');
  });

  it('says so when the new one cannot be had, and keeps the old one', async () => {
    const server = fakeServer();
    const base = globalThis.fetch;
    vi.stubGlobal('fetch', vi.fn(async (url, init) => { if (String(url).includes('wait=1')) throw new TypeError('Failed to fetch'); return base(url, init); }));
    server.opts.answer = () => old;
    mount();
    await open();
    expect(row('issue:3')).not.toBe(null);
    expect(state.work.lastError).toContain('Could not update the work');
    expect(state.work.updating).toBe(false);
  });
});

describe('the node panel follows the layer', () => {
  it('shows Open work on the selected node when the layer comes on, and takes it away when it goes off, without the node chosen again', async () => {
    fakeServer();
    mount();
    await selectNode(state.nodes.find((n) => n.id === 'billing'));
    await settle();
    expect(openWorkLinks()).toEqual([]);
    const title = $('drawer-title').textContent;
    layer(true);
    await settle();
    expect(openWorkLinks()).toEqual(['Pull requestPR #7 · Page the invoices Open ↗']);
    expect($('drawer-title').textContent).toBe(title);
    expect(document.querySelectorAll('#spec-drawer [data-corn="work-links"]')).toHaveLength(1);
    layer(false);
    await settle();
    expect(openWorkLinks()).toEqual([]);
    expect($('drawer-title').textContent).toBe(title);
  });
});

describe('the Work view\'s controls, in the header (spec 0015 D5)', () => {
  const group = () => document.querySelector('[data-corn="header"] [data-corn="view-controls"]');
  const waiting = () => group().querySelector('[data-work-toggle="waiting"]');
  const list = () => group().querySelector('[data-action="toggle-forge"]');
  const header = () => document.querySelector('[data-corn="header"]');
  const press = (el) => el.dispatchEvent(new MouseEvent('click', { bubbles: true }));

  it('sit after the View switch and before the Layers chip, shown only in the Work view, with no row of toggles over the map', async () => {
    fakeServer();
    mount();
    expect(group().hidden).toBe(true); // the Map has nothing of its own there: its Replay is on the Layers menu's History row (D6)
    pageInstance().emit('work:open', { id: null });
    await settle();
    expect(state.view).toBe('work');
    expect(group().hidden).toBe(false);
    const all = [...header().querySelectorAll('*')];
    expect(all.indexOf(header().querySelector('[data-corn="view-switch"]'))).toBeLessThan(all.indexOf(group()));
    expect(all.indexOf(group())).toBeLessThan(all.indexOf(header().querySelector('[data-corn="layers-button"]')));
    expect(document.querySelector('.hx-work-bar, [data-corn="work-bar"]')).toBe(null);
    expect([...group().querySelectorAll('button')].map((b) => b.textContent)).toEqual(['Inbox', 'Graph', 'Waiting on you', 'List']); // "All work" is not a button; Inbox · Graph lead (spec 0016 D1)
    closeWork();
    expect(group().hidden).toBe(true);
  });

  it('Waiting on you is a toggle with no count in its name, off for all the work; List keeps its wiring', async () => {
    fakeServer();
    mount();
    pageInstance().emit('work:open', { id: null });
    await settle();
    expect(waiting().getAttribute('aria-pressed')).toBe('false');
    expect(waiting().textContent).toBe('Waiting on you');
    press(waiting());
    expect(state.work.waiting).toBe(true);
    expect(waiting().getAttribute('aria-pressed')).toBe('true');
    expect(waiting().textContent).toBe('Waiting on you');
    press(waiting());
    expect(state.work.waiting).toBe(false);
    expect(waiting().getAttribute('aria-pressed')).toBe('false');
    expect(list().hidden).toBe(false); // a signed-in maintainer of a forge
    expect(list().getAttribute('aria-controls')).toBe('forge-panel');
    expect(list().getAttribute('aria-expanded')).toBe('false');
    press(list());
    await settle();
    expect(list().getAttribute('aria-expanded')).toBe('true');
  });
});

describe('the Work inbox (spec 0016)', () => {
  const group = () => document.querySelector('[data-corn="view-controls"]');
  const inbox = () => document.querySelector('[data-corn="inbox"]');
  const as = (k) => group().querySelector(`[data-work-as="${k}"]`);
  const waiting = () => group().querySelector('[data-work-toggle="waiting"]');
  const rows = () => [...inbox().querySelectorAll('[data-corn="row"]')].map((r) => r.dataset.id);
  const press = (el) => el.dispatchEvent(new MouseEvent('click', { bubbles: true }));
  const key = (k, target = document.body) => target.dispatchEvent(new KeyboardEvent('keydown', { key: k, bubbles: true, cancelable: true }));

  it('is where the Work view opens: the queue over the stage, its groups and rows, Waiting on you left to the Graph (D1, D2)', async () => {
    fakeServer();
    mount();
    pageInstance().emit('work:open', { id: null });
    await settle();
    expect(inbox().hidden).toBe(false);
    expect(as('inbox').getAttribute('aria-pressed')).toBe('true');
    expect(as('graph').getAttribute('aria-pressed')).toBe('false');
    expect(waiting().hidden).toBe(true);
    expect(inbox().querySelector('.hx-inbox-sub').textContent).toBe('Nothing waits on you');
    expect(rows()).toEqual(['issue:3']); // In motion (the open pull request) starts folded
    const sections = [...inbox().querySelectorAll('[data-corn="section"]')].map((g) => g.dataset.group);
    expect(sections).toEqual(['unclaimed', 'motion']);
    for (const el of inbox().querySelectorAll('[data-corn]')) expect(el.getAttribute('part')).toBe(el.dataset.corn);
    press(inbox().querySelector('[data-inbox-group="motion"]'));
    expect(rows()).toEqual(['issue:3', 'pull:7']);
  });

  it('a row selects its piece of work in the node panel; J moves to the next row', async () => {
    fakeServer();
    mount();
    pageInstance().emit('work:open', { id: null });
    await settle();
    press(inbox().querySelector('[data-inbox-group="motion"]'));
    press(inbox().querySelector('[data-id="issue:3"]'));
    await settle();
    expect(state.selectedNode && state.selectedNode.id).toBe('issue:3');
    expect(inbox().querySelector('[data-id="issue:3"] [data-inbox-open]').getAttribute('aria-current')).toBe('true');
    key('j', inbox().querySelector('[data-id="issue:3"] [data-inbox-open]'));
    await settle();
    expect(state.selectedNode && state.selectedNode.id).toBe('pull:7');
  });

  it('a selection moves the mark on the rows that are there: none is made again', async () => {
    fakeServer();
    mount();
    pageInstance().emit('work:open', { id: null });
    await settle();
    press(inbox().querySelector('[data-inbox-group="motion"]'));
    const els = () => [...inbox().querySelectorAll('[data-corn="row"]')];
    const before = els();
    const mark = () => els().map((el) => [el.classList.contains('is-selected'), el.querySelector('[data-inbox-open]').getAttribute('aria-current'), el.querySelector('[data-inbox-open]').tabIndex]);
    expect(mark()).toEqual([[false, null, 0], [false, null, -1]]);
    press(inbox().querySelector('[data-id="pull:7"]'));
    await settle();
    expect(mark()).toEqual([[false, null, -1], [true, 'true', 0]]);
    press(inbox().querySelector('[data-id="issue:3"]'));
    await settle();
    expect(mark()).toEqual([[true, 'true', 0], [false, null, -1]]);
    els().forEach((el, i) => expect(el).toBe(before[i]));
  });

  it('asks ahead for the pull request the pointer rests on, once, and for nothing a pointer passes over', async () => {
    fakeServer();
    mount();
    pageInstance().emit('work:open', { id: null });
    await settle();
    press(inbox().querySelector('[data-inbox-group="motion"]'));
    const detail = () => vi.mocked(globalThis.fetch).mock.calls.filter(([u]) => /\/pulls\/7$/.test(String(u))).length;
    const over = (id) => inbox().querySelector(`[data-id="${id}"]`).dispatchEvent(new Event('pointerover', { bubbles: true }));
    over('pull:7');
    await vi.advanceTimersByTimeAsync(40);
    over('issue:3');
    await vi.advanceTimersByTimeAsync(400);
    expect(detail()).toBe(0);
    over('pull:7');
    await vi.advanceTimersByTimeAsync(400);
    expect(detail()).toBe(1);
  });

  it('nothing is drawn on the map under the queue; the map is drawn when it is gone', async () => {
    fakeServer();
    mount();
    pageInstance().emit('work:open', { id: null });
    await settle();
    const frames = async () => { for (let i = 0; i < 3; i++) await new Promise((r) => requestAnimationFrame(r)); };
    await frames();
    draws = 0;
    render.render();
    await frames();
    expect(draws).toBe(0);
    key('g');
    await frames();
    expect(draws).toBeGreaterThan(0);
  });

  it('G and the Graph button switch to the lanes, remembered; Waiting on you is back with them (D1)', async () => {
    fakeServer();
    mount();
    pageInstance().emit('work:open', { id: null });
    await settle();
    key('g');
    expect(inbox().hidden).toBe(true);
    expect(as('graph').getAttribute('aria-pressed')).toBe('true');
    expect(waiting().hidden).toBe(false);
    expect(localStorage.getItem('cornfield.work.as')).toBe('graph');
    press(as('inbox'));
    expect(inbox().hidden).toBe(false);
    expect(localStorage.getItem('cornfield.work.as')).toBe('inbox');
  });

  it('a picked row shows Around it beside the queue: the code it touches, by app (D5)', async () => {
    fakeServer();
    mount();
    pageInstance().emit('work:open', { id: null });
    await settle();
    expect(inbox().querySelector('[data-group="around"]')).toBe(null);
    press(inbox().querySelector('[data-id="issue:3"] [data-inbox-open]'));
    await settle();
    const around = inbox().querySelector('[data-group="around"]');
    expect(around).not.toBe(null);
    expect(inbox().classList.contains('is-picked')).toBe(true);
    expect([...around.querySelectorAll('[data-inbox-map]')].map((b) => b.dataset.inboxMap)).toEqual(['auth']);
    expect(around.querySelector('[data-inbox-graph]').textContent).toBe('Show in Graph');
  });

  it('speaks in the config\'s words (core/strings.js)', async () => {
    setStrings({ inbox: 'Queue', graph: 'Lanes', inboxUnclaimed: 'Unowned', startAgent: 'Assign a bot' });
    try {
      fakeServer();
      mount();
      pageInstance().emit('work:open', { id: null });
      await settle();
      expect(as('inbox').textContent).toBe('Queue');
      expect(as('graph').textContent).toBe('Lanes');
      expect(inbox().getAttribute('aria-label')).toBe('Queue');
      expect(inbox().querySelector('[data-group="unclaimed"] .hx-inbox-group-title').textContent).toBe('Unowned');
      expect(inbox().querySelector('[data-id="issue:3"] [data-inbox-act]').textContent).toBe('Assign a bot');
    } finally { setStrings({}); }
  });

  it('`?view=work&as=graph` opens the lanes', async () => {
    fakeServer();
    mount();
    void followWorkAddress('?view=work&as=graph');
    await settle();
    expect(state.view).toBe('work');
    expect(inbox().hidden).toBe(true);
    expect(as('graph').getAttribute('aria-pressed')).toBe('true');
  });
});
