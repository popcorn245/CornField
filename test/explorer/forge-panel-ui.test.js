// @vitest-environment happy-dom
/**
 * The issues and PRs panel in a page (CF-07), through the page's own markup (explorer/index.html) with a fake server
 * behind `fetch` and a recording canvas: nothing appears without a forge; with one, the button opens the panel (focus
 * on its title, Escape closes it, inert while closed), the lists and their filters, links out, a pull request
 * selected asks for its files and checks and lights the nodes they are on the map, a file on no node is listed, a
 * failing check lights its tests, a node button selects the node, errors and rate limits are a line in words, and on a
 * phone the panel is a bottom sheet. Everything it does is said through the map's live region.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
// @ts-expect-error plain JS modules, no declarations
import { state } from '../../explorer/state.js';
import * as render from '../../explorer/render.js';
// @ts-expect-error plain JS modules, no declarations
import { setMap } from '../../explorer/view.js';
// @ts-expect-error plain JS modules, no declarations
import { initForgePanel, resetForgePanelForTests, openForge, closeForge, refreshForge, showWorkRef } from '../../explorer/forge-panel.js';
// @ts-expect-error plain JS modules, no declarations
import { initWorkView, resetWorkViewForTests } from '../../explorer/work-view.js';
// @ts-expect-error plain JS modules, no declarations
import { initKeyboard, resetKeyboardForTests } from '../../explorer/keyboard.js';
// @ts-expect-error plain JS modules, no declarations
import { initSheets, sheetState, expandSheet } from '../../explorer/sheets.js';
// @ts-expect-error plain JS modules, no declarations
import { closeDrawer } from '../../explorer/panels.js';
import { explorerPage } from '../helpers.js';

const page = explorerPage({ pieces: ['map'] });
const body = /<body>([\s\S]*)<\/body>/.exec(page)[1].replace(/<script[\s\S]*?<\/script>/g, '');

const node = (id, type, file, extra = {}) => ({ id, type, x: 0, y: 0, r: 20, color: '#336699', label: id, degree: 1, ...(file ? { file } : {}), ...extra });
const MAP = {
  nodes: [
    node('root', 'root', 'package.json'), node('pkg-server', 'pkg', 'server', { label: 'server' }), node('core-server', 'core', 'server/server.js', { label: 'server.js', parent: 'pkg-server' }),
    node('core-meals', 'core', 'server/meals.js', { label: 'meals.js', parent: 'pkg-server' }), node('tests-auth', 'core', 'test/server/auth.test.js', { label: 'auth.test.js' }),
    // What a deploy restarts: a machine, a stack and its containers (the compose and world derivers' nodes)
    node('machine-nas', 'machine', undefined, { label: 'nas' }), node('stack-web', 'stack', undefined, { label: 'web' }),
    node('container-app', 'container', undefined, { label: 'app', stack: 'web' }), node('container-db', 'container', undefined, { label: 'db', stack: 'web' }),
  ],
  edges: [{ from: 'root', to: 'pkg-server' }, { from: 'pkg-server', to: 'core-server' }, { from: 'pkg-server', to: 'core-meals' }, { from: 'root', to: 'tests-auth' },
    { from: 'root', to: 'machine-nas' }, { from: 'machine-nas', to: 'stack-web' }, { from: 'stack-web', to: 'container-app' }, { from: 'stack-web', to: 'container-db' }],
};

const user = (login) => ({ login, url: `https://git.example.test/${login}` });
const pr = (number, title, extra = {}) => ({
  number, title, state: 'open', draft: false, author: user('agent-four'), labels: [], head: { ref: `branch-${number}`, sha: `sha${number}` }, base: { ref: 'main' },
  url: `https://git.example.test/owner/name/pull/${number}`, createdAt: '2026-10-17T10:00:00Z', updatedAt: '2026-10-17T11:00:00Z', mergedAt: null, ...extra,
});
const PULLS = {
  open: [pr(13, 'Lint everything', { labels: ['agent'] }), pr(12, 'Meals page'), pr(14, 'Half done', { draft: true, author: user('maintainer-one') })],
  closed: [pr(9, 'Old work', { state: 'merged', author: user('maintainer-one') }), pr(8, 'Dropped', { state: 'closed' })],
};
const issue = (number, title, extra = {}) => ({ number, title, state: 'open', author: user('maintainer-one'), labels: ['v1'], comments: 0, url: `https://git.example.test/owner/name/issues/${number}`, createdAt: '2026-10-16T10:00:00Z', updatedAt: '2026-10-16T12:00:00Z', closedAt: null, ...extra });
const DETAIL = {
  12: {
    pull: PULLS.open[1],
    files: [
      { path: 'server/server.js', status: 'modified', previousPath: null, additions: 3, deletions: 1 },
      { path: 'server/meals.js', status: 'added', previousPath: null, additions: 40, deletions: 0 },
      { path: 'docs/specs/proposals/0013-meals.json', status: 'added', previousPath: null, additions: 40, deletions: 0 },
    ],
    checks: [{ id: 'run:41', name: 'test', state: 'success', url: 'https://git.example.test/runs/41', rerunnable: false }],
  },
  13: {
    pull: PULLS.open[0],
    files: [{ path: 'server/server.js', status: 'modified', previousPath: null, additions: 2, deletions: 2 }],
    checks: [
      { id: 'run:42', name: 'vitest test/server/auth.test.js', state: 'failure', url: 'https://git.example.test/runs/42', rerunnable: true, canRerun: true },
      { id: 'run:43', name: 'lint', state: 'failure', url: null, rerunnable: false, canRerun: false },
      { id: 'run:44', name: 'build', state: 'running', url: null, rerunnable: false },
    ],
  },
};

// What /api/forge/work answers (server/forge-routes.js): #12 is the spec PR of proposal 0013-meals, #13 closes issue 5, #9 landed
const WORK = {
  agents: { authors: ['agent-four'], labels: [], branchPrefixes: ['claude/'], bots: true },
  pulls: [
    { ...PULLS.open[0], body: 'Fixes #5', updatedAt: '2026-10-18T11:00:00Z' },
    { ...PULLS.open[1], body: '', head: { ref: 'spec/meals', sha: 'sha12' }, updatedAt: '2026-10-17T11:00:00Z' },
    { ...PULLS.closed[0], body: 'Closes #5', author: user('maintainer-one'), updatedAt: '2026-10-12T11:00:00Z' },
  ],
  issues: [issue(5, 'Sign-in')],
  branches: [{ name: 'main', sha: 'm', protected: true }, { name: 'claude/5-notes', sha: 'n', protected: false }, { name: 'claude/lone', sha: 'l', protected: false }, { name: 'human/idea', sha: 'h', protected: false }],
  specs: [{ pull: 12, slug: '0013-meals' }],
  specsProblem: null,
};

const run = (id, name, state, extra = {}) => ({
  id, workflow: `${name.toLowerCase().replace(/\s+/g, '-')}.yml`, name, title: `Run ${id}`, event: 'push', branch: 'main', sha: 'abc1234def5678', state, actor: user('maintainer-one'),
  url: `https://git.example.test/owner/name/actions/runs/${id}`, createdAt: '2026-10-19T10:00:00Z', updatedAt: '2026-10-19T11:00:00Z', restarts: [], ...extra,
});
const DEPLOYS = [
  run('9004', 'Deploy web', 'success', { restarts: ['stack-web'] }),
  run('9003', 'Deploy media', 'running', { title: 'Deploy media', actor: null }),
  run('9002', 'Deploy nas', 'failure', { restarts: ['nas', 'ghost-node'] }),
  run('9001', 'Deploy web', 'cancelled', { restarts: ['web'] }),
];

// What GET /proposals lists (server/proposals.js): a spec PR's proposal, one only in a worktree, one that could not be read
const PROPOSALS = [
  { slug: '0013-meals', title: 'Meals', summary: 'Adds /meals, read from the basket.', spec: '0013', source: 'pull/12', pull: { number: 12, draft: false, author: 'agent-four' }, counts: { added: 4, changed: 1, removed: 0, scenarios: 3 }, errors: 0, review: null },
  { slug: '0014-draft', title: 'Draft idea', summary: '', spec: '0014', source: 'pull/14', pull: { number: 14, draft: true, author: 'maintainer-one' }, counts: { added: 1, changed: 0, removed: 2, scenarios: 0 }, errors: 1, review: null },
  { slug: '0015-local', title: 'Local only', summary: 'Only in a worktree.', spec: null, source: 'w-1', counts: { added: 0, changed: 2, removed: 0, scenarios: 1 }, errors: 0, review: null },
  { slug: '0016-broken', title: '0016-broken', source: 'checkout', error: 'It is not valid JSON.' },
];

const NOW = Date.parse('2026-10-19T12:00:00Z');
const $ = (id) => document.getElementById(id);
const q = (sel) => document.querySelector(sel);
/** The words of the notice line, without its Retry button */
const notice = () => { const el = $('forge-notice').cloneNode(true); el.querySelector('button')?.remove(); return el.textContent.trim(); };
const qa = (sel) => [...document.querySelectorAll(sel)];
const click = (el) => el.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }));
const key = (el, k) => { const e = new KeyboardEvent('keydown', { key: k, bubbles: true, cancelable: true }); el.dispatchEvent(e); return e; };
const settle = async () => { for (let i = 0; i < 8; i++) await new Promise((r) => setTimeout(r, 0)); };
const said = async () => { await new Promise((r) => setTimeout(r, 50)); return $('map-announcer').textContent; };
const choose = (id, value) => { const el = $(id); el.value = value; el.dispatchEvent(new Event('change', { bubbles: true })); };
const rows = () => qa('#forge-list .hx-forge-item');
/** A row's piece of work shown in the node panel (the Work view is not in this page, so the node panel shows it alone, as it shows work older than the graph's 14 days) */
const show = async (kind, key) => { await showWorkRef(kind, String(key)); await settle(); };

/** A fake server behind `fetch`: the forge routes, and a record of every call */
function fakeServer(opts = {}) {
  const calls = [];
  const json = (status, data) => ({ ok: status < 400, status, headers: new Headers(), json: async () => data });
  const mock = vi.fn(async (url, init = {}) => {
    calls.push({ url, init });
    if (opts.down) throw new TypeError('Failed to fetch');
    const u = new URL(url, 'http://localhost');
    if (init.method === 'POST') {
      const answer = opts.posts && opts.posts[u.pathname];
      return answer ? json(answer.status ?? 200, answer.body) : json(404, { ok: false, error: 'No such action.' });
    }
    const override = opts.answers && opts.answers[u.pathname + u.search];
    if (override) return json(override.status ?? 200, override.body);
    const at = '2026-10-19T11:58:00.000Z';
    if (u.pathname === '/proposals') return json(200, opts.proposals || PROPOSALS);
    if (u.pathname === '/api/forge/pulls') return json(200, { ok: true, forge: 'github', repo: 'owner/name', at, rate: '4990 of 5000 GitHub calls left; the count resets at 12:30 UTC (in about 30 minutes).', items: PULLS[u.searchParams.get('state')] || [...PULLS.open, ...PULLS.closed] });
    if (u.pathname === '/api/forge/issues') return json(200, { ok: true, forge: 'github', repo: 'owner/name', at, rate: '', items: [issue(5, 'Sign-in'), issue(3, 'Forge adapters', { labels: [], author: user('agent-four') }), issue(4, 'Odd link', { url: 'javascript:alert(1)' })] });
    if (u.pathname === '/api/forge/deploys') return json(200, { ok: true, forge: 'github', repo: 'owner/name', at, rate: '', items: opts.deploys || DEPLOYS });
    if (u.pathname === '/api/forge/work') return json(200, { ok: true, forge: 'github', repo: 'owner/name', at, rate: '', ...(opts.work || WORK) });
    const one = /^\/api\/forge\/pulls\/(\d+)$/.exec(u.pathname);
    if (one && DETAIL[one[1]]) return json(200, { ok: true, forge: 'github', repo: 'owner/name', at, rate: '', ...DETAIL[one[1]] });
    return json(404, { ok: false, error: `GitHub has no pull request #${one ? one[1] : '?'} in owner/name, or this sign-in cannot see it.`, code: 'not-found' });
  });
  vi.stubGlobal('fetch', mock);
  return { calls, mock, urls: () => calls.map((c) => c.url) };
}

function mount({ forge = { type: 'github', url: 'https://github.com', repo: 'owner/name' }, signIn = { login: 'maintainer-one' } } = {}) {
  document.body.innerHTML = body;
  document.documentElement.lang = 'en';
  const ctx = new Proxy({}, { get: (_t, k) => (k === 'measureText' ? (t) => ({ width: t.length * 6 }) : () => {}), set: () => true });
  const canvas = $('graph-canvas');
  canvas.getContext = () => ctx;
  Object.defineProperty(canvas.parentElement, 'clientWidth', { value: 1000, configurable: true });
  Object.defineProperty(canvas.parentElement, 'clientHeight', { value: 700, configurable: true });
  Object.assign(state, { canvas, ctx, labelCanvas: null, proposal: null, view: 'orbit', selectedNode: null, isFreeform: false, scenario: null, searchQuery: '' });
  Object.assign(state.activeLayers, { stack: false, machine: false, container: false }); // the layers that start off
  state.camera = { x: 0, y: 0, zoom: 1 };
  render.resize();
  state.baseNodes = MAP.nodes.map((n) => ({ ...n }));
  state.baseEdges = MAP.edges;
  setMap(MAP.nodes.map((n) => ({ ...n })), MAP.edges);
  resetKeyboardForTests();
  initKeyboard();
  initSheets();
  resetForgePanelForTests(() => NOW);
  resetWorkViewForTests();
  const on = initForgePanel({ forge, signIn }, { clock: () => NOW });
  initWorkView({ offered: !!forge }); // answers the node panel for a piece of work (work:panel)
  return on;
}

const sceneNode = (id) => render.getScene().nodes.find((n) => n.id === id);

beforeEach(() => { localStorage.clear(); history.replaceState(null, '', '/'); });
afterEach(() => { closeForge({ restoreFocus: false }); closeDrawer(); vi.unstubAllGlobals(); document.body.innerHTML = ''; });

describe('with no forge in the config', () => {
  it('shows nothing, asks nothing, and the page is as it was', async () => {
    const server = fakeServer();
    expect(mount({ forge: null })).toBe(false);
    expect($('forge-btn').hidden).toBe(true);
    expect($('forge-panel').hidden).toBe(true);
    expect($('forge-panel').inert).toBe(true);
    openForge({ tab: 'pulls' });
    expect($('forge-panel').classList.contains('forge-open')).toBe(false);
    expect(server.calls).toEqual([]);
  });
});

describe('with a forge but nobody signed in (Stage 1)', () => {
  it('shows nothing and asks nothing: the server has nobody to ask the forge as', async () => {
    const server = fakeServer();
    expect(mount({ signIn: false })).toBe(false);
    expect($('forge-btn').hidden).toBe(true);
    expect($('forge-panel').hidden).toBe(true);
    openForge({ tab: 'pulls' });
    expect($('forge-panel').classList.contains('forge-open')).toBe(false);
    expect(server.calls).toEqual([]);
  });
});

describe('opening and closing', () => {
  it('a button opens the panel on Specs with the focus on its title, loads the proposals, and says so; the counts of the other tabs are read quietly', async () => {
    const server = fakeServer();
    expect(mount()).toBe(true);
    expect($('forge-btn').hidden).toBe(false);
    expect($('forge-btn').getAttribute('aria-expanded')).toBe('false');
    expect($('forge-panel').inert).toBe(true);
    click($('forge-btn'));
    await settle();
    expect($('forge-panel').inert).toBe(false);
    expect($('forge-panel').classList.contains('forge-open')).toBe(true);
    expect($('forge-btn').getAttribute('aria-expanded')).toBe('true');
    expect(document.activeElement).toBe($('forge-title'));
    expect(q('[data-forge-kind="specs"]').getAttribute('aria-pressed')).toBe('true');
    expect(server.urls()).toContain('/proposals');
    expect(rows().map((r) => r.querySelector('.hx-forge-title').textContent)).toEqual(['Meals', 'Draft idea', 'Local only', '0016-broken']);
    expect($('forge-status').textContent).toMatch(/^1 to decide · 4 proposals, as of /);
    expect(qa('[data-forge-kind] .hx-forge-count').map((c) => c.textContent)).toEqual(['1', '3', '3', '', '', '']); // Specs shows what waits on you (the one spec PR to decide), the others their totals
    expect(await said()).toBe('4 specs shown, 1 to decide');
    click(q('[data-forge-kind="pulls"]'));
    await settle();
    expect(server.urls().filter((u) => u.startsWith('/api/forge/pulls'))).toEqual(['/api/forge/pulls?state=open&limit=100']); // the count's read is the list's
    expect(rows().map((r) => r.querySelector('.hx-forge-title').textContent)).toEqual(['Lint everything', 'Meals page', 'Half done']);
    expect($('forge-status').textContent).toBe('3 of 3 pull requests, as of 2 minutes ago');
    expect($('forge-rate').textContent).toMatch(/^4990 of 5000 GitHub calls left/);
  });

  it('Escape closes it, gives the button the focus back and inerts the panel; the second open does not ask again', async () => {
    const server = fakeServer();
    mount();
    click($('forge-btn'));
    await settle();
    expect(key($('forge-title'), 'Escape').defaultPrevented).toBe(true);
    expect($('forge-panel').inert).toBe(true);
    expect($('forge-panel').classList.contains('forge-open')).toBe(false);
    expect(document.activeElement).toBe($('forge-btn'));
    expect($('forge-btn').getAttribute('aria-expanded')).toBe('false');
    expect(await said()).toBe('Work list closed');
    const asked = server.calls.filter((c) => c.url.startsWith('/api/forge')).length;
    click($('forge-btn'));
    await settle();
    expect(server.calls.filter((c) => c.url.startsWith('/api/forge'))).toHaveLength(asked); // the forge is not asked again
    click(q('[data-action="close-forge"]'));
    expect($('forge-panel').inert).toBe(true);
    expect(document.activeElement).toBe($('forge-btn'));
  });

  it('a field keeps its own Escape', async () => {
    fakeServer();
    mount();
    openForge({ tab: 'pulls' });
    await settle();
    expect(key($('forge-text'), 'Escape').defaultPrevented).toBe(false);
    expect($('forge-panel').classList.contains('forge-open')).toBe(true);
  });
});

describe('the lists and their filters', () => {
  it('lists each pull request with its state, who and when, labels, and a link out to the forge', async () => {
    fakeServer();
    mount();
    openForge({ tab: 'pulls' });
    await settle();
    const [lint, , draft] = rows();
    expect(lint.querySelector('.hx-forge-meta').textContent).toBe('Open #13 · agent-four · 2 days ago');
    expect([...lint.querySelectorAll('.hx-forge-label')].map((l) => l.textContent)).toEqual(['agent']);
    expect(draft.querySelector('.hx-forge-state').textContent).toBe('Draft');
    const out = lint.querySelector('a.hx-forge-out');
    expect(out.getAttribute('href')).toBe('https://git.example.test/owner/name/pull/13');
    expect(out.getAttribute('target')).toBe('_blank');
    expect(out.getAttribute('rel')).toBe('noreferrer');
    expect(out.getAttribute('aria-label')).toBe('Open pull request 13 on GitHub (new tab)');
  });

  it('filters by state (merged asks for the closed ones), label, author and a search, and says how many', async () => {
    const server = fakeServer();
    mount();
    openForge({ tab: 'pulls' });
    await settle();
    choose('forge-author', 'maintainer-one');
    expect(rows().map((r) => r.querySelector('.hx-forge-title').textContent)).toEqual(['Half done']);
    expect($('forge-status').textContent).toMatch(/^1 of 3 pull requests/);
    expect(await said()).toBe('1 of 3 pull requests shown');
    choose('forge-author', '');
    choose('forge-label', 'agent');
    expect(rows()).toHaveLength(1);
    choose('forge-label', '');
    $('forge-text').value = 'meals';
    $('forge-text').dispatchEvent(new Event('input', { bubbles: true }));
    expect(rows().map((r) => r.querySelector('.hx-forge-title').textContent)).toEqual(['Meals page']);
    $('forge-text').value = 'nothing like it';
    $('forge-text').dispatchEvent(new Event('input', { bubbles: true }));
    expect(q('.hx-forge-empty').textContent).toBe('No pull request matches these filters.');
    $('forge-text').value = '';
    $('forge-text').dispatchEvent(new Event('input', { bubbles: true }));
    choose('forge-state', 'merged');
    await settle();
    expect(server.urls().at(-1)).toBe('/api/forge/pulls?state=closed&limit=100');
    expect(rows().map((r) => r.querySelector('.hx-forge-title').textContent)).toEqual(['Old work']);
    choose('forge-state', 'closed');
    expect(rows().map((r) => r.querySelector('.hx-forge-title').textContent)).toEqual(['Dropped']);
    expect(server.calls.filter((c) => c.url !== '/proposals')).toHaveLength(2); // merged and closed share one list (the proposals are read once at load, for the number)
    expect([...$('forge-state').options].map((o) => o.textContent)).toEqual(['Open', 'Merged', 'Closed', 'All']);
  });

  it('an issue\'s row selects it, with a link out beside it; a link that is not the forge\'s web address is not a link', async () => {
    const server = fakeServer();
    mount();
    openForge({ tab: 'pulls' });
    await settle();
    click(q('[data-forge-kind="issues"]'));
    await settle();
    expect(server.urls().at(-1)).toBe('/api/forge/issues?state=open&limit=100');
    expect(q('[data-forge-kind="issues"]').getAttribute('aria-pressed')).toBe('true');
    expect(q('[data-forge-kind="pulls"]').getAttribute('aria-pressed')).toBe('false');
    expect([...$('forge-state').options].map((o) => o.textContent)).toEqual(['Open', 'Closed', 'All']);
    expect(qa('#forge-list [data-work-ref]').map((b) => b.getAttribute('data-work-ref'))).toEqual(['issue:5', 'issue:3', 'issue:4']);
    const links = qa('#forge-list a.hx-forge-out');
    expect(links.map((a) => a.getAttribute('href'))).toEqual(['https://git.example.test/owner/name/issues/5', 'https://git.example.test/owner/name/issues/3']);
    expect(rows()[0].textContent).toContain('Sign-in');
    expect(rows()[2].querySelector('a')).toBe(null);
    expect(rows()[2].textContent).toContain('Odd link');
    expect(rows()[0].querySelector('[data-forge-agent]')).toBe(null); // the actions are the node panel's
    choose('forge-label', 'v1');
    expect(rows().map((r) => r.querySelector('.hx-forge-title').textContent)).toEqual(['Sign-in', 'Odd link']);
    click(q('[data-forge-kind="pulls"]'));
    expect(rows()).toHaveLength(3);
    expect($('forge-label').value).toBe(''); // a kind starts with its own filters
  });
});

describe('a pull request in the node panel', () => {
  // A row of the list (or a link) names the pull request; with no Work view in the page it is shown in the node panel alone, the way work older than the graph's 14 days is
  async function select(n) {
    await show('pull', n);
  }

  it('from a row into the node panel and back, by the keyboard: the row opens its node in the list\'s place (spec 0015 D3), Escape or Back gives the row the focus again, ✕ closes both', async () => {
    fakeServer();
    mount();
    openForge({ tab: 'pulls' });
    await settle();
    const row = () => q('[data-work-ref="pull:12"]');
    row().focus();
    click(row());
    await settle();
    // one place on the right: the node panel takes the list's, and has the focus (the list is inert behind it)
    expect($('spec-drawer').classList.contains('drawer-open')).toBe(true);
    expect($('forge-panel').classList.contains('forge-open')).toBe(false);
    expect($('forge-panel').inert).toBe(true);
    expect($('spec-drawer').contains(document.activeElement)).toBe(true);
    expect($('drawer-back').hidden).toBe(false);
    expect($('drawer-back').textContent).toBe('Back to the list');
    expect(key($('drawer-title'), 'Escape').defaultPrevented).toBe(true);
    expect($('spec-drawer').classList.contains('drawer-open')).toBe(false);
    expect($('forge-panel').classList.contains('forge-open')).toBe(true);
    expect(document.activeElement).toBe(row()); // back on the row it came from, marked as the one shown
    expect(row().getAttribute('aria-pressed')).toBe('true');
    key(row(), 'Escape'); // and the list's own Escape closes the list, and the selection with it
    expect($('forge-panel').classList.contains('forge-open')).toBe(false);
    openForge({ tab: 'pulls' });
    await settle();
    click(row());
    await settle();
    click($('drawer-back')); // Back does what Escape does
    await settle();
    expect(document.activeElement).toBe(row());
    click(row());
    await settle();
    expect([$('spec-drawer').classList.contains('drawer-open'), $('forge-panel').classList.contains('forge-open')]).toEqual([true, false]); // the marked row brings its node back in the list's place
    click(q('#spec-drawer [data-action="close-drawer"]')); // ✕ closes both
    await new Promise((r) => setTimeout(r, 10));
    expect($('spec-drawer').classList.contains('drawer-open')).toBe(false);
    expect($('forge-panel').classList.contains('forge-open')).toBe(false);
    expect(state.selectedNode).toBe(null);
  });

  it('asks for its files and checks and shows them in the node panel, with what the files are on the map', async () => {
    const server = fakeServer();
    mount();
    openForge({ tab: 'pulls' });
    await settle();
    q('[data-work-ref="pull:12"]').focus();
    click(q('[data-work-ref="pull:12"]'));
    await settle();
    expect(server.urls()).toContain('/api/forge/pulls/12');
    expect(q('[data-work-ref="pull:12"]').getAttribute('aria-pressed')).toBe('true');
    expect($('spec-drawer').contains(document.activeElement)).toBe(true); // the node panel takes the list's place (spec 0015 D3), and the focus with it
    expect($('forge-list').hidden).toBe(false); // the list does not give way to a detail of its own: it waits behind, for Back
    expect($('forge-panel').inert).toBe(true);
    expect($('spec-drawer').classList.contains('drawer-open')).toBe(true);
    expect($('drawer-title').textContent).toBe('Meals page');
    expect($('drawer-badge').textContent).toBe('Pull request');
    expect(state.forgeLit).toBeUndefined(); // nothing is lit on the map any more: the Work view draws what a pull request touches
    expect(await said()).toBe('Pull request 12, Meals page: 3 files, 2 on the map. 1 check passed.');
  });

  it('lists every file, one on no node too, each node with a button; and the checks with their words', async () => {
    fakeServer();
    mount();
    await select(12);
    const files = qa('#forge-detail .hx-forge-file');
    expect(files.map((f) => f.querySelector('code').textContent)).toEqual(['server/server.js', 'server/meals.js', 'docs/specs/proposals/0013-meals.json']);
    expect(files[0].textContent).toContain('modified');
    expect(files[0].textContent).toContain('+3');
    expect(files[0].textContent).toContain('−1');
    expect(files[0].querySelector('button').textContent).toBe('server.js');
    expect(files[2].textContent).toContain('not on the map');
    expect(files[2].querySelector('button')).toBe(null);
    expect(q('#forge-detail [data-sec="checks"] .hx-sec-toggle').textContent).toBe('Checks 1 · 1 check passed'); // a section with its count (spec 0015 D4)
    expect(q('#forge-detail [data-sec="files"] .hx-sec-toggle').textContent).toBe('Files 3 · 2 on the map');
    expect(q('#forge-detail .hx-forge-check').textContent).toContain('passed');
    expect(q('#forge-detail .hx-forge-check a').getAttribute('href')).toBe('https://git.example.test/runs/41');
    expect(q('#forge-detail a.hx-forge-open[href="https://git.example.test/owner/name/pull/12"]').textContent).toBe('Open on GitHub ↗');
    expect(q('#forge-detail .hx-forge-key')).toBe(null); // nothing is lit, so there is no key to what is lit
  });

  it('carries a theme hook on the list, the detail and their parts, so a brand needs no class name', async () => {
    fakeServer();
    mount();
    openForge({ tab: 'pulls' });
    await settle();
    expect($('forge-filter-chip').getAttribute('data-corn')).toBe('filter-chip');
    const [lint] = rows();
    expect(lint.querySelector('[data-corn="tag"]').textContent).toBe('agent');
    expect(lint.querySelector('a[data-corn="out-link"]').getAttribute('href')).toBe('https://git.example.test/owner/name/pull/13');
    expect(lint.querySelector('button[data-corn="row"]').getAttribute('data-work-ref')).toBe('pull:13');
    await select(12);
    expect(q('#forge-detail').getAttribute('data-corn')).toBe('work-detail');
    expect(qa('#forge-detail [data-corn="file"]').length).toBe(3);
    expect(qa('#forge-detail [data-corn="node-chip"]').map((b) => b.textContent)).toEqual(['server.js', 'meals.js']);
    expect(q('#forge-detail [data-corn="open-link"]').getAttribute('data-corn-kind')).toBe('secondary');
    expect(q('#forge-detail .hx-forge-check [data-corn="text-link"]').getAttribute('href')).toBe('https://git.example.test/runs/41');
  });

  it('a failing check names the test files it is about; one that names none says so', async () => {
    fakeServer();
    mount();
    await select(13);
    const checks = qa('#forge-detail .hx-forge-check');
    expect(checks.map((c) => c.querySelector('.hx-forge-state').textContent)).toEqual(['failed', 'failed', 'running']);
    expect(checks[0].querySelector('.hx-forge-lights').textContent).toBe('Names test/server/auth.test.js');
    expect(checks[1].querySelector('.hx-forge-lights').textContent).toBe('Names no test file');
    expect(checks[2].querySelector('.hx-forge-lights')).toBe(null);
    expect(q('#forge-detail [data-sec="checks"] .hx-sec-toggle').textContent).toBe('Checks 3 · 2 failed, 1 still running');
    expect(q('#forge-detail [data-sec="checks"] .hx-sec-toggle').getAttribute('aria-expanded')).toBe('true'); // it holds the action: Re-run
    expect(await said()).toMatch(/1 file, 1 on the map\. 2 failed, 1 still running\.$/);
  });

  it('a node button selects the node on the map, and says it', async () => {
    fakeServer();
    mount();
    await select(12);
    click(q('[data-forge-node="core-meals"]'));
    await settle();
    expect(state.selectedNode.id).toBe('core-meals');
    expect($('spec-drawer').classList.contains('drawer-open')).toBe(true);
    expect(await said()).toBe('meals.js, core');
  });

  it('the node panel letting go (another node, or closed) lets go of the pull request: the next row asks again', async () => {
    const server = fakeServer();
    mount();
    openForge({ tab: 'pulls' });
    await settle();
    await select(12);
    closeDrawer();
    await settle();
    expect(q('[data-work-ref="pull:12"]').getAttribute('aria-pressed')).toBe('false');
    server.calls.length = 0;
    await select(12);
    expect(server.urls().filter((u) => u === '/api/forge/pulls/12').length).toBeGreaterThan(0);
  });

  it('follows the map when its nodes change (a proposal opening)', async () => {
    fakeServer();
    mount();
    await select(12);
    setMap(MAP.nodes.filter((n) => n.id !== 'core-server').map((n) => ({ ...n })), MAP.edges.filter((e) => e.to !== 'core-server'));
    await settle();
    expect(qa('#forge-detail .hx-forge-file')[0].querySelector('button').textContent).toBe('server');
  });

  it('a pull request that touches no node says so and leaves the map as it was', async () => {
    fakeServer({ answers: { '/api/forge/pulls/14': { body: { ok: true, at: '2026-10-19T11:58:00.000Z', rate: '', pull: PULLS.open[2], files: [{ path: 'README.md', status: 'modified', previousPath: null, additions: 1, deletions: 0 }], checks: [] } } } });
    mount();
    await select(14);
    expect(sceneNode('root').alpha).toBe(1);
    expect(q('#forge-detail .hx-forge-file').textContent).toContain('not on the map');
    expect(q('#forge-detail [data-sec="checks"] .hx-sec-toggle').textContent).toBe('Checks 0 · No checks');
  });
});

describe('a forge\'s words in the node panel (the actions\' place, `forge-detail`)', () => {
  const BAD = '<img src=x onerror="alert(1)">';
  const EVIL = 'javascript:alert(1)';
  /** Nothing the forge wrote became markup, and every link in the node panel goes to an http(s) address */
  const clean = () => {
    const drawer = $('spec-drawer');
    expect(drawer.querySelectorAll('img, script, iframe, [onerror], [onclick]').length).toBe(0);
    const hrefs = [...drawer.querySelectorAll('a[href]')].filter((a) => !a.hidden).map((a) => a.getAttribute('href'));
    expect(hrefs.every((h) => /^https?:\/\//.test(h))).toBe(true);
    return drawer.textContent;
  };

  it('a pull request: its title, branch, checks, files and links are text, and a link that is not a web address is none', async () => {
    const pull = pr(66, `Title ${BAD}`, { head: { ref: `branch-${BAD}`, sha: 'sha66' }, url: EVIL, author: user(BAD) });
    fakeServer({ answers: { '/api/forge/pulls/66': { body: { ok: true, at: '2026-10-19T11:58:00.000Z', rate: '', pull, files: [{ path: `server/${BAD}.js`, status: 'added', previousPath: null, additions: 1, deletions: 0 }], checks: [{ id: 'run:9', name: `check ${BAD}`, state: 'failure', url: EVIL, rerunnable: true, canRerun: true }], specs: [{ slug: `0099-${BAD}`, path: 'docs/specs/proposals/0099.json', approved: false }] } } } });
    mount();
    openForge({ tab: 'pulls' });
    await settle();
    await show('pull', 66);
    expect(q('#forge-detail').dataset.workKind).toBe('pull');
    const text = clean();
    expect(text).toContain(`check ${BAD}`);
    expect(text).toContain(`server/${BAD}.js`);
    expect(text).toContain(`0099-${BAD}`);
    expect($('drawer-title').textContent).toBe(`Title ${BAD}`);
  });

  it('an issue older than the graph, read from its own route: its title is text, and its address is no link', async () => {
    fakeServer({ answers: { '/api/forge/issues/66': { body: { ok: true, issue: issue(66, `Issue ${BAD}`, { url: EVIL, author: user(BAD) }) } } } });
    mount();
    openForge({ tab: 'issues' });
    await settle();
    await show('issue', 66);
    expect(q('#forge-detail').dataset.workKind).toBe('issue');
    expect($('drawer-title').textContent).toBe(`Issue ${BAD}`);
    expect(q('#forge-detail [data-forge-agent="issue:66"]')).not.toBe(null);
    clean();
  });

  it('a deploy: its title, branch and restarts are text, and its logs are a link only to a web address', async () => {
    fakeServer({ deploys: [run('9666', `Deploy ${BAD}`, 'failure', { title: `Deploy ${BAD}`, branch: BAD, url: EVIL, restarts: [BAD] })] });
    mount();
    openForge({ tab: 'deploys' });
    await settle();
    await show('deploy', '9666');
    expect(q('#forge-detail').dataset.workKind).toBe('deploy');
    const text = clean();
    expect(text).toContain(BAD);
    expect(q('#forge-detail a[href]')).toBe(null); // no logs link: the address is not a web one
  });

  it('a proposal from the specs list: its title and slug are text, and Review carries them as data', async () => {
    const slug = `0099-a"b'${BAD}`;
    fakeServer({ proposals: [{ slug, title: `Spec ${BAD}`, summary: BAD, spec: '0099', source: `w-${BAD}`, counts: { added: 0, changed: 0, removed: 0, scenarios: 0 }, errors: 0, review: null }] });
    mount();
    openForge({ tab: 'specs' });
    await settle();
    await show('proposal', slug);
    expect(q('#forge-detail').dataset.workKind).toBe('proposal');
    expect($('drawer-title').textContent).toBe(`Spec ${BAD}`);
    const review = q('#forge-detail [data-work-action="review"]');
    expect(review.dataset.slug).toBe(slug);
    expect(review.dataset.source).toBe(`w-${BAD}`);
    clean();
  });
});

describe('when the forge or the server cannot answer', () => {
  it('says a rate limit in the server\'s words, and keeps the panel usable', async () => {
    fakeServer({ answers: { '/api/forge/pulls?state=open&limit=100': { status: 429, body: { ok: false, error: 'GitHub\'s limit for this sign-in is used up; it resets at 21:14 UTC (in about 6 minutes).', code: 'rate-limited' } } } });
    mount();
    openForge({ tab: 'pulls' });
    await settle();
    expect($('forge-notice').hidden).toBe(false);
    expect(notice()).toBe('Could not load the pull requests. GitHub\'s limit for this sign-in is used up; it resets at 21:14 UTC (in about 6 minutes).');
    expect(q('#forge-notice [data-action="retry-forge"]').textContent).toBe('Retry'); // every failure offers Retry
    expect(rows()).toHaveLength(0);
    expect(await said()).toBe(notice());
  });

  it('says an older answer is older, with why', async () => {
    fakeServer({ answers: { '/api/forge/pulls?state=open&limit=100': { body: { ok: true, at: '2026-10-19T09:00:00.000Z', rate: '', stale: 'GitHub did not answer within 15 seconds; try again in a minute.', items: PULLS.open } } } });
    mount();
    openForge({ tab: 'pulls' });
    await settle();
    expect(notice()).toBe('Showing an older answer. GitHub did not answer within 15 seconds; try again in a minute.');
    expect($('forge-status').textContent).toBe('3 of 3 pull requests, as of 3 hours ago');
    expect(rows()).toHaveLength(3);
  });

  it('says a sign-in that ended, and a server that is gone', async () => {
    fakeServer({ answers: { '/api/forge/pulls?state=open&limit=100': { status: 401, body: { ok: false, error: 'Sign in first.' } } } });
    mount();
    openForge({ tab: 'pulls' });
    await settle();
    expect($('forge-notice').textContent).toMatch(/^Your sign-in has ended/);
    closeForge({ restoreFocus: false });
    fakeServer({ down: true });
    mount();
    openForge({ tab: 'pulls' });
    await settle();
    expect($('forge-notice').textContent).toMatch(/could not be reached/);
  });

  it('a pull request that cannot be read says why in the node panel', async () => {
    fakeServer();
    mount();
    await show('pull', 12);
    expect(q('#forge-detail .hx-forge-file')).not.toBe(null);
    fakeServer({ answers: { '/api/forge/pulls/13': { status: 404, body: { ok: false, error: 'GitHub has no pull request #13 in owner/name, or this sign-in cannot see it.' } } } });
    await show('pull', 13);
    expect($('forge-act-note').textContent).toBe('Could not load pull request 13. GitHub has no pull request #13 in owner/name, or this sign-in cannot see it.'); // a link that names nothing is a line in the list, said through the live region
  });

  it('Refresh asks again past the server\'s cache, the list and the selected pull request', async () => {
    const server = fakeServer();
    mount();
    openForge({ tab: 'pulls' });
    await settle();
    click(q('[data-work-ref="pull:12"]'));
    await settle();
    server.calls.length = 0;
    click(q('[data-action="refresh-forge"]'));
    await settle();
    expect(server.urls()).toEqual(['/api/forge/pulls?state=open&limit=100', '/api/forge/pulls/12']);
    expect(server.calls.map((c) => c.init.cache)).toEqual(['reload', 'reload']);
    await refreshForge();
    expect(await said()).not.toBe('');
  });
});

describe('on a phone', () => {
  const phone = (matches) => vi.stubGlobal('matchMedia', (query) => ({ matches: matches && /max-width: 767px/.test(query), media: query, addEventListener() {}, removeEventListener() {} }));

  it('is a bottom sheet in the dock: expanded when opened, a peek when collapsed, and not there when closed', async () => {
    phone(true);
    fakeServer();
    mount();
    expect($('forge-panel').parentElement.id).toBe('sheet-dock');
    expect(sheetState('forge')).toBe('peek');
    expect($('forge-panel').querySelector('.hx-sheet-handle')).not.toBe(null);
    openForge({ tab: 'pulls' });
    await settle();
    expect(sheetState('forge')).toBe('expanded');
    expect($('forge-panel').dataset.sheetState).toBe('expanded');
    expect($('forge-panel').querySelector('.hx-sheet-handle').getAttribute('aria-expanded')).toBe('true');
    click($('forge-panel').querySelector('.hx-sheet-handle'));
    expect(sheetState('forge')).toBe('peek');
    click($('forge-panel').querySelector('.hx-sheet-handle'));
    expect(sheetState('forge')).toBe('expanded');
    closeForge();
    expect(sheetState('forge')).toBe('peek');
    expect($('forge-panel').inert).toBe(true);
  });

  it('a row shows the node\'s sheet and the list takes its leave (they take turns, spec 0010 D7); a node button in it selects that node', async () => {
    phone(true);
    fakeServer();
    mount();
    openForge({ tab: 'pulls' });
    await settle();
    click(q('[data-work-ref="pull:12"]'));
    await settle();
    expect($('forge-panel').classList.contains('forge-open')).toBe(false);
    expect($('spec-drawer').classList.contains('drawer-open')).toBe(true);
    expandSheet('drawer'); // a tap on a sheet at its peek expands it first (spec 0010 D7)
    click(q('[data-forge-node="core-server"]'));
    await settle();
    expect(state.selectedNode.id).toBe('core-server');
  });

  it('a row chosen from the keyboard: the list gives way, and the focus goes into the node panel, never to the page', async () => {
    phone(true);
    fakeServer();
    mount();
    openForge({ tab: 'pulls' });
    await settle();
    const row = q('[data-work-ref="pull:12"]');
    row.focus();
    click(row);
    row.blur(); // the list went inert under it: a browser takes the focus away
    await settle();
    expect($('forge-panel').classList.contains('forge-open')).toBe(false);
    expect(document.activeElement).toBe($('drawer-title'));
  });
});

describe('the Agents tab', () => {
  const tab = () => q('[data-forge-kind="work"]');
  const groups = () => qa('#forge-list .hx-forge-group');
  const titles = () => qa('.hx-forge-gtitle').map((h) => h.textContent.replace(/\s*↗$/, '').trim());
  const rowTitles = (g) => [...g.querySelectorAll('.hx-forge-title')].map((t) => t.textContent.trim());
  const open = async (opts) => {
    const server = fakeServer(opts);
    mount();
    openForge({ tab: 'pulls' });
    await settle();
    click(tab());
    await settle();
    return server;
  };

  it('is a third tab that reads the work in one request, once, and groups it by proposal, then issue, then neither', async () => {
    const server = await open();
    expect(tab().getAttribute('aria-pressed')).toBe('true');
    expect(server.urls().filter((u) => u !== '/proposals')).toEqual(['/api/forge/pulls?state=open&limit=100', '/api/forge/work', '/api/agent-runs']); // the runs (issue #80) come with the work
    expect(titles()).toEqual(['Proposal 0013-meals', '#5 Sign-in', 'Not linked to an issue or a proposal']);
    expect(rowTitles(groups()[0])).toEqual(['Meals page']);
    expect(rowTitles(groups()[1])).toEqual(['Lint everything', 'Branch claude/5-notes']);
    expect(rowTitles(groups()[2])).toEqual(['Branch claude/lone']);
    expect($('forge-status').textContent).toBe('3 groups, 4 pieces of work, 4 by agents, as of 2 minutes ago');
    // The pull request tab's filters give way to the two of this tab
    expect($('forge-filters').hidden).toBe(true);
    expect($('forge-work-filters').hidden).toBe(false);
    // Going back and forth asks for nothing again
    click(q('[data-forge-kind="pulls"]'));
    click(tab());
    await settle();
    expect(server.urls().filter((u) => u.includes('/work'))).toHaveLength(1);
    expect($('forge-filters').hidden).toBe(true);
  });

  it('says what each group holds, and which work is an agent\'s and why, in words as well as a mark', async () => {
    await open();
    expect(groups().map((g) => g.querySelector('.hx-forge-meta').textContent)).toEqual([
      '1 pull request, 1 by an agent', '1 pull request, 1 branch, 2 by agents', '1 branch, 1 by an agent',
    ]);
    const lint = q('[data-work-ref="pull:13"]');
    expect(lint.querySelector('.hx-forge-agent').textContent).toBe('Agent');
    expect(lint.querySelector('.hx-forge-why').textContent).toBe('listed author agent-four');
    const branch = qa('.hx-forge-branch')[0];
    expect(branch.textContent).toContain('claude/5-notes');
    expect(branch.textContent).toContain('no pull request yet');
    expect(branch.querySelector('.hx-forge-why').textContent).toBe('branch starts with claude/');
    expect(q('[data-work-ref="pull:12"]').parentElement.textContent).toContain('Spec PR for 0013-meals');
    // A heading names its list
    const list = groups()[1].querySelector('ul');
    expect(document.getElementById(list.getAttribute('aria-labelledby')).textContent).toContain('#5 Sign-in');
    // A group of an issue links out to it
    expect(groups()[1].querySelector('.hx-forge-gout').getAttribute('href')).toBe('https://git.example.test/owner/name/issues/5');
  });

  it('shows open work, the finished with a switch, and only the agents\' with the other', async () => {
    await open();
    expect(q('[data-work-ref="pull:9"]')).toBe(null);
    const finished = $('forge-work-finished');
    finished.checked = true;
    finished.dispatchEvent(new Event('change', { bubbles: true }));
    expect(q('[data-work-ref="pull:9"]')).not.toBe(null);
    expect(q('[data-work-ref="pull:9"]').querySelector('.hx-forge-agent')).toBe(null);
    const agents = $('forge-work-agents');
    agents.checked = true;
    agents.dispatchEvent(new Event('change', { bubbles: true }));
    expect(q('[data-work-ref="pull:9"]')).toBe(null);
    expect(qa('#forge-list .hx-forge-item').length).toBe(4);
    expect(await said()).toBe('3 groups, 4 pieces of work, 4 by agents');
    agents.checked = false;
    agents.dispatchEvent(new Event('change', { bubbles: true }));
    finished.checked = false;
    finished.dispatchEvent(new Event('change', { bubbles: true }));
    expect(q('[data-work-ref="pull:9"]')).toBe(null);
  });

  it('a pull request in a group selects like any other: its files and checks are asked for and the node panel shows them', async () => {
    const server = await open();
    click(q('[data-work-ref="pull:12"]'));
    await settle();
    expect(server.urls()).toContain('/api/forge/pulls/12');
    expect(q('[data-work-ref="pull:12"]').getAttribute('aria-pressed')).toBe('true');
    expect(qa('#forge-detail .hx-forge-file').length).toBe(3);
  });

  it('is announced, its tab is a pressed button, and a refresh asks the server again for the work', async () => {
    const server = await open();
    expect(await said()).toBe('3 groups, 4 pieces of work, 4 by agents');
    await refreshForge();
    expect(server.calls.filter((c) => c.url === '/api/forge/work')).toHaveLength(2);
    expect(server.calls.at(-1).init.cache).toBe('reload');
    expect(q('[data-forge-kind="pulls"]').getAttribute('aria-pressed')).toBe('false');
  });

  it('with nothing to group says so, and with the spec PRs unreadable says that in a line', async () => {
    await open({ work: { ...WORK, pulls: [], branches: [], specs: [] } });
    expect($('forge-list').textContent).toContain('No work here yet.');
    closeForge({ restoreFocus: false });
    await open({ work: { ...WORK, specsProblem: 'GitHub did not answer.' } });
    expect($('forge-notice').hidden).toBe(false);
    expect(notice()).toBe('Spec pull requests could not all be read: GitHub did not answer.');
  });

  it('says a failure in words, as the other tabs do', async () => {
    await open({ answers: { '/api/forge/work': { status: 502, body: { ok: false, error: 'GitHub did not answer.' } } } });
    expect(notice()).toBe('Could not load the work. GitHub did not answer.');
    expect(groups()).toHaveLength(0);
  });

  it('on a phone it is the same sheet, and a pull request selected there shows its files in it', async () => {
    vi.stubGlobal('matchMedia', (query) => ({ matches: /max-width: 767px/.test(query), media: query, addEventListener() {}, removeEventListener() {} }));
    await open();
    expect($('forge-panel').parentElement.id).toBe('sheet-dock');
    expect(sheetState('forge')).toBe('expanded');
    expect(groups()).toHaveLength(3);
    click(q('[data-work-ref="pull:13"]'));
    await settle();
    expect(qa('#forge-detail .hx-forge-file').length).toBe(1);
  });
});

describe('actions: landing a green pull request and re-running a failed check', () => {
  const LANDED = { status: 200, body: { ok: true, merged: true, number: 12, sha: 'fff0000000000000000000000000000000000000', head: 'sha12' } };
  const mockCalls = () => /** @type {any} */ (globalThis.fetch).mock.calls.map(([url, init]) => ({ url, init: init || {} }));
  const posts = () => mockCalls().filter((c) => c.init.method === 'POST');

  const select = async (n) => {
    openForge({ tab: 'pulls' });
    await settle();
    click(q(`[data-work-ref="pull:${n}"]`));
    await settle();
  };

  it('a green, open, ready pull request has Land it; the others say what comes first, in one Next line (spec 0015 D4)', async () => {
    fakeServer();
    mount();
    await select(12);
    expect(q('[data-forge-merge]').textContent).toBe('Land it …');
    const bar = () => q('#forge-detail [data-corn="actions"]');
    expect(bar().querySelector('.hx-actions-row > [data-forge-merge]')).toBe(bar().querySelector('.hx-actions-row > *')); // the primary action, first, with Open on the forge beside it
    expect(bar().querySelector('.hx-forge-open')).not.toBe(null);
    expect(bar().querySelector('.hx-next')).toBe(null); // nothing comes first
    expect(q('#forge-detail .hx-forge-why')).toBe(null); // and nothing to explain
    await select(13);
    expect(q('[data-forge-merge]')).toBe(null);
    const off = bar().querySelector('.hx-btn--approve');
    expect(off.disabled).toBe(true); // Land it, there and off, with why on its title and what comes first under it
    expect(off.getAttribute('title')).toBe("Can't land yet: vitest test/server/auth.test.js failed, lint failed, build is still running. Next: re-run vitest test/server/auth.test.js below, then re-run lint on the forge, then wait for build to finish, then press Refresh.");
    expect(bar().querySelector('.hx-next').textContent).toBe('Then: re-run vitest test/server/auth.test.js and lint on the forge, and Land it once build finishes (1 check running).');
    expect(q('#forge-detail .hx-forge-why')).toBe(null); // the paragraph is gone; Re-run stays in Checks, which is open
    expect(q('#forge-detail [data-sec="checks"] [data-forge-rerun]')).not.toBe(null);
  });

  it('a draft says it is a draft', async () => {
    fakeServer({ answers: { '/api/forge/pulls/14': { body: { ok: true, pull: PULLS.open[2], files: [], checks: [{ id: 'run:1', name: 'test', state: 'success', url: null, rerunnable: false, canRerun: false }] } } } });
    mount();
    await select(14);
    expect(q('[data-forge-merge]')).toBe(null);
    expect(q('#forge-detail [data-corn="actions"] .hx-next').textContent).toBe('Then: mark it ready for review on the forge, and Land it.');
  });

  it('Land it opens a confirm dialog that shows exactly what will land, announced, with the focus on Cancel', async () => {
    fakeServer();
    mount();
    await select(12);
    click(q('[data-forge-merge]'));
    const dialog = q('#forge-confirm [role="dialog"]');
    expect($('forge-confirm').hidden).toBe(false);
    expect(dialog.getAttribute('aria-modal')).toBe('true');
    expect(dialog.getAttribute('aria-labelledby')).toBe('forge-confirm-title');
    expect($('forge-confirm-title').textContent).toBe('Land pull request #12?');
    const facts = qa('#forge-confirm dt').map((dt) => [dt.textContent, dt.nextElementSibling.textContent]);
    expect(facts).toEqual([
      ['Pull request', '#12 Meals page'], ['Commit', 'sha12'], ['From', 'branch-12'], ['Into', 'main'], ['How', 'A merge commit, made by GitHub'], ['Checks', '1 check passed'],
    ]);
    expect(qa('#forge-confirm .hx-confirm-checks li').map((li) => li.textContent.trim())).toEqual(['passed test']);
    expect($('forge-confirm').textContent).toMatch(/Nothing is deployed/);
    expect(document.activeElement).toBe(q('[data-action="forge-confirm-cancel"]'));
    expect(await said()).toMatch(/^Land pull request #12\? Pull request: #12 Meals page\. Commit: sha12\./);
    expect(posts()).toEqual([]);
  });

  it('the focus cannot leave the dialog; Escape or Cancel closes it, the focus back on the button', async () => {
    fakeServer();
    mount();
    await select(12);
    click(q('[data-forge-merge]'));
    $('forge-btn').focus();
    expect(document.activeElement).toBe(q('[data-action="forge-confirm-cancel"]'));
    expect(key(q('[data-action="forge-confirm-cancel"]'), 'Escape').defaultPrevented).toBe(true);
    expect($('forge-confirm').hidden).toBe(true);
    $('forge-btn').focus();
    expect(document.activeElement).toBe($('forge-btn'));
    q('[data-forge-merge]').focus();
    expect(document.activeElement).toBe(q('[data-forge-merge]'));
    click(q('[data-forge-merge]'));
    click(q('[data-action="forge-confirm-cancel"]'));
    expect($('forge-confirm').hidden).toBe(true);
    expect(document.activeElement).toBe(q('[data-forge-merge]'));
    expect(posts()).toEqual([]);
  });

  it('Tab stays inside the dialog, both ways, and a map key does not reach the map', async () => {
    fakeServer();
    mount();
    await select(12);
    click(q('[data-forge-merge]'));
    const cancel = q('[data-action="forge-confirm-cancel"]');
    const go = q('[data-action="forge-confirm-go"]');
    const tab = (el, shiftKey = false) => { const e = new KeyboardEvent('keydown', { key: 'Tab', shiftKey, bubbles: true, cancelable: true }); el.dispatchEvent(e); return e; };
    expect(tab(cancel).defaultPrevented).toBe(true);
    expect(document.activeElement).toBe(go);
    tab(go);
    expect(document.activeElement).toBe(cancel);
    tab(cancel, true);
    expect(document.activeElement).toBe(go);
    const seen = vi.fn();
    document.addEventListener('keydown', seen);
    key(go, 'ArrowLeft');
    document.removeEventListener('keydown', seen);
    expect(seen).not.toHaveBeenCalled();
  });

  it('confirming posts the head that was shown, says it landed, and looks at the forge again', async () => {
    const server = fakeServer({ posts: { '/api/forge/pulls/12/merge': LANDED } });
    mount();
    await select(12);
    click(q('[data-forge-merge]'));
    click(q('[data-action="forge-confirm-go"]'));
    await settle();
    const sent = posts();
    expect(sent).toHaveLength(1);
    expect(sent[0].url).toBe('/api/forge/pulls/12/merge');
    expect(JSON.parse(sent[0].init.body)).toEqual({ sha: 'sha12' });
    expect(sent[0].init.headers['Content-Type']).toBe('application/json');
    expect($('forge-confirm').hidden).toBe(true);
    expect(q('.hx-forge-detail .hx-forge-notice').textContent).toBe('Pull request #12 landed as fff0000.');
    expect(await said()).toBe('Pull request #12 landed as fff0000.');
    expect(server.urls().filter((u) => u === '/api/forge/pulls/12')).toHaveLength(2);
  });

  it('after landing, the other tabs are read again when next shown, not from before it', async () => {
    const server = fakeServer({ posts: { '/api/forge/pulls/12/merge': LANDED } });
    mount();
    openForge({ tab: 'pulls' });
    await settle();
    click(q('[data-forge-kind="work"]')); // the Agents tab, loaded before the landing
    await settle();
    click(q('[data-forge-kind="pulls"]'));
    await settle();
    click(q('[data-work-ref="pull:12"]'));
    await settle();
    click(q('[data-forge-merge]'));
    click(q('[data-action="forge-confirm-go"]'));
    await settle();
    const before = server.urls().filter((u) => u === '/api/forge/work').length;
    click(q('[data-forge-kind="work"]'));
    await settle();
    expect(server.urls().filter((u) => u === '/api/forge/work')).toHaveLength(before + 1);
  });

  it('three clicks on Land it send one request', async () => {
    fakeServer({ posts: { '/api/forge/pulls/12/merge': LANDED } });
    mount();
    await select(12);
    click(q('[data-forge-merge]'));
    const go = q('[data-action="forge-confirm-go"]');
    click(go);
    click(go);
    click(go);
    await settle();
    expect(posts()).toHaveLength(1);
  });

  it('a refusal is said in the server\'s words and nothing is shown as landed', async () => {
    fakeServer({ posts: { '/api/forge/pulls/12/merge': { status: 409, body: { ok: false, code: 'conflict', error: 'Pull request #12 has changed since it was looked at (its head is now abc0000); look again before landing it.' } } } });
    mount();
    await select(12);
    click(q('[data-forge-merge]'));
    click(q('[data-action="forge-confirm-go"]'));
    await settle();
    expect(q('.hx-forge-detail .hx-forge-notice').textContent).toBe('Pull request #12 was not landed: Pull request #12 has changed since it was looked at (its head is now abc0000); look again before landing it.');
    expect(q('.hx-forge-detail .hx-forge-notice--ok')).toBe(null);
    expect(await said()).toMatch(/^Pull request #12 was not landed/);
  });

  it('a server that is gone is said, and the panel does not claim it landed', async () => {
    const server = fakeServer({ posts: { '/api/forge/pulls/12/merge': LANDED } });
    mount();
    await select(12);
    click(q('[data-forge-merge]'));
    server.mock.mockImplementation(async () => { throw new TypeError('Failed to fetch'); });
    click(q('[data-action="forge-confirm-go"]'));
    await settle();
    expect(q('.hx-forge-detail .hx-forge-notice').textContent).toBe('Pull request #12 was not landed: cornfield could not be reached. Look at the forge before trying again.');
  });

  it('a failed check the forge can re-run has Re-run, which posts the head and the check; one it cannot says why', async () => {
    fakeServer({ posts: { '/api/forge/pulls/13/rerun': { status: 202, body: { ok: true, rerun: true, number: 13, check: 'run:42', name: 'vitest test/server/auth.test.js' } } } });
    mount();
    await select(13);
    const buttons = qa('[data-forge-rerun]');
    expect(buttons.map((b) => b.dataset.forgeRerun)).toEqual(['run:42']);
    expect(buttons[0].getAttribute('aria-label')).toBe('Re-run vitest test/server/auth.test.js');
    const checks = qa('.hx-forge-check');
    expect(checks[1].textContent).toMatch(/GitHub does not let cornfield re-run this one: re-run it there\./);
    expect(checks[2].querySelector('button')).toBe(null);
    expect(checks[2].textContent).not.toMatch(/re-run/);
    click(buttons[0]);
    await settle();
    const sent = posts();
    expect(sent).toHaveLength(1);
    expect(sent[0].url).toBe('/api/forge/pulls/13/rerun');
    expect(JSON.parse(sent[0].init.body)).toEqual({ sha: 'sha13', check: 'run:42' });
    expect(q('.hx-forge-detail .hx-forge-notice').textContent).toBe('vitest test/server/auth.test.js is running again.');
    expect(await said()).toBe('vitest test/server/auth.test.js is running again.');
  });

  it('what an action came to is said, and shown only with the pull request it was for: another chosen while it was sent does not carry it', async () => {
    fakeServer({ posts: { '/api/forge/pulls/13/rerun': { status: 202, body: { ok: true, rerun: true, number: 13, check: 'run:42', name: 'vitest test/server/auth.test.js' } } } });
    const answer = /** @type {any} */ (globalThis.fetch);
    let open = () => {};
    const gate = new Promise((r) => { open = r; });
    vi.stubGlobal('fetch', vi.fn(async (url, init = {}) => { if (init.method === 'POST') await gate; return answer(url, init); }));
    mount();
    await select(13);
    click(q('[data-forge-rerun="run:42"]'));
    await settle();
    expect(q('[data-forge-rerun="run:42"]').getAttribute('aria-disabled')).toBe('true'); // busy while it is sent: aria-disabled, never `disabled`, so the focus stays
    expect(q('[data-forge-rerun="run:42"]').disabled).toBe(false);
    click(q('[data-work-ref="pull:12"]')); // another pull request, while the re-run is on its way
    await settle();
    open();
    await settle();
    expect($('drawer-title').textContent).toBe('Meals page');
    expect(q('#forge-detail').textContent).not.toContain('running again'); // #12's panel says nothing of #13's check
    expect(await said()).toBe('vitest test/server/auth.test.js is running again.'); // it is said all the same
  });

  it('a passing check has no Re-run and nothing to explain', async () => {
    fakeServer();
    mount();
    await select(12);
    expect(q('[data-forge-rerun]')).toBe(null);
    expect(q('.hx-forge-check').textContent).not.toMatch(/re-run/i);
  });

  it('the buttons are real buttons, in the tab order', async () => {
    fakeServer();
    mount();
    await select(12);
    const merge = q('[data-forge-merge]');
    expect([merge.tagName, merge.getAttribute('type'), merge.tabIndex]).toEqual(['BUTTON', 'button', 0]);
  });
});

describe('deploys: the list and the node panel', () => {
  const tab = () => q('[data-forge-kind="deploys"]');
  async function openDeploys(opts) {
    const server = fakeServer(opts);
    mount();
    openForge({ tab: 'pulls' });
    await settle();
    click(tab());
    await settle();
    return server;
  }
  const selectDeploy = async (id) => {
    q(`[data-work-ref="deploy:${id}"]`).focus();
    click(q(`[data-work-ref="deploy:${id}"]`));
    await settle();
  };
  const titles = () => rows().map((r) => r.querySelector('.hx-forge-title').textContent);

  it('lists the last deploys, newest first, with their state, branch, commit, who and when, and what each restarts', async () => {
    const server = await openDeploys();
    expect(server.urls().at(-1)).toBe('/api/forge/deploys?limit=100');
    expect(tab().getAttribute('aria-pressed')).toBe('true');
    expect(q('[data-forge-kind="pulls"]').getAttribute('aria-pressed')).toBe('false');
    expect(titles()).toEqual(['Deploy web · Run 9004', 'Deploy media', 'Deploy nas · Run 9002', 'Deploy web · Run 9001']);
    const first = rows()[0];
    expect(first.querySelector('.hx-forge-state').textContent).toBe('Succeeded');
    expect(first.querySelector('.hx-forge-meta').textContent).toBe('Succeeded main · abc1234 · maintainer-one · 1 hour ago');
    expect(first.querySelector('.hx-forge-label').textContent).toBe('Restarts 3 nodes'); // the stack and its two containers
    expect(rows()[1].querySelector('.hx-forge-label').textContent).toBe('Not mapped to a node'); // listed, not dropped
    expect(rows()[1].querySelector('.hx-forge-meta').textContent).not.toContain('null');
    expect(rows()[2].querySelector('.hx-forge-label').textContent).toBe('Restarts 1 node');
    expect(first.querySelector('a.hx-forge-out').getAttribute('aria-label')).toBe('Open deploy Deploy web on GitHub (new tab)');
    expect($('forge-status').textContent).toMatch(/^4 of 4 deploys, as of 2 minutes ago$/);
    expect($('forge-label').parentElement.hidden).toBe(true);
    expect($('forge-author').parentElement.hidden).toBe(true);
    expect($('forge-text').placeholder).toBe('Workflow, branch, commit, who'); // no numbers or labels to search for
    expect([...$('forge-state').options].map((o) => o.textContent)).toEqual(['All', 'Succeeded', 'Failed', 'Running or waiting', 'Cancelled or skipped']);
    expect(await said()).toBe('4 deploys shown');
  });

  it('selecting one shows it in the node panel: what it restarted, a stack with its containers, and its logs on the forge; nothing more is asked', async () => {
    const server = await openDeploys();
    const asked = server.urls().filter((u) => u.startsWith('/api/forge/deploys')).length;
    await selectDeploy('9004');
    expect(server.urls().filter((u) => u.startsWith('/api/forge/deploys')).length).toBe(asked); // the list holds what it restarted
    expect(q('[data-work-ref="deploy:9004"]').getAttribute('aria-pressed')).toBe('true');
    expect($('spec-drawer').contains(document.activeElement)).toBe(true); // in the list's place (spec 0015 D3)
    expect($('drawer-badge').textContent).toBe('Deploy');
    expect(q('#forge-detail [data-sec="restarted"] .hx-sec-toggle').textContent).toBe('Restarted 3');
    expect(qa('#forge-detail [data-forge-node]').map((b) => b.textContent)).toEqual(['web · layer off', 'app · layer off', 'db · layer off']); // the Map's layers for them are off here
    expect(q('#forge-detail a[href]').textContent).toBe('Open the logs on GitHub ↗');
    expect(q('#forge-detail a[href]').getAttribute('href')).toBe('https://git.example.test/owner/name/actions/runs/9004');
    expect(q('#forge-detail [data-forge-rerun]')).toBe(null); // cornfield has no route that runs a workflow again
    expect(await said()).toBe('Deploy Deploy web of main, succeeded: 3 nodes restarted on the map.');
  });

  it('a failed deploy says a node the config names that is not on the map', async () => {
    await openDeploys();
    await selectDeploy('9002');
    expect(qa('#forge-detail [data-forge-node]').map((b) => b.textContent)).toEqual(['nas · layer off']); // found by its label
    expect(q('#forge-detail .hx-forge-notice').textContent).toBe('ghost-node is named in the config but not on the map.');
    expect(await said()).toBe('Deploy Deploy nas of main, failed: 1 node restarted on the map, 1 named that is not on the map.');
  });

  it('a deploy the config maps to nothing is listed, and says so', async () => {
    await openDeploys();
    await selectDeploy('9003');
    expect(q('#forge-detail .hx-forge-notice').textContent).toContain('No node is mapped to this deploy.');
    expect(q('#forge-detail .hx-forge-notice').textContent).toContain('deploys.restarts');
    expect(qa('#forge-detail [data-forge-node]')).toHaveLength(0);
    expect(await said()).toBe('Deploy Deploy media of main, running. No node is mapped to it.');
  });

  it('shows one thing at a time: a deploy after a pull request lets the pull request go', async () => {
    fakeServer();
    mount();
    openForge({ tab: 'pulls' });
    await settle();
    click(q('[data-work-ref="pull:12"]'));
    await settle();
    expect(q('#forge-detail .hx-forge-file')).not.toBe(null);
    click(tab());
    await settle();
    await selectDeploy('9004');
    expect(q('#forge-detail').getAttribute('data-work-kind')).toBe('deploy');
    expect(q('#forge-detail [data-sec="restarted"] .hx-sec-toggle').textContent).toBe('Restarted 3');
    click(q('[data-forge-kind="pulls"]'));
    click(q('[data-work-ref="pull:12"]'));
    await settle();
    expect(qa('#forge-detail .hx-forge-file')).toHaveLength(3);
    expect(q('#forge-detail').getAttribute('data-work-kind')).toBe('pull');
  });

  it('filters by state and a search; the deploy in the node panel stays', async () => {
    await openDeploys();
    await selectDeploy('9004');
    choose('forge-state', 'failure');
    expect(titles()).toEqual(['Deploy nas · Run 9002']);
    choose('forge-state', 'running');
    expect(titles()).toEqual(['Deploy media']);
    choose('forge-state', 'other');
    expect(titles()).toEqual(['Deploy web · Run 9001']);
    choose('forge-state', 'all');
    $('forge-text').value = 'nas';
    $('forge-text').dispatchEvent(new Event('input', { bubbles: true }));
    expect(titles()).toEqual(['Deploy nas · Run 9002']);
    $('forge-text').value = 'abc1234 main';
    $('forge-text').dispatchEvent(new Event('input', { bubbles: true }));
    expect(rows()).toHaveLength(4);
    $('forge-text').value = 'nothing like it';
    $('forge-text').dispatchEvent(new Event('input', { bubbles: true }));
    expect(q('.hx-forge-empty').textContent).toBe('No deploy matches these filters.');
    expect(q('#forge-detail [data-sec="restarted"] .hx-sec-toggle').textContent).toBe('Restarted 3');
  });

  it('a node button selects the node on the map', async () => {
    await openDeploys();
    await selectDeploy('9004');
    click(q('[data-forge-node="container-db"]'));
    await settle();
    expect(state.selectedNode.id).toBe('container-db');
    expect(await said()).toBe('db, container');
  });

  it('follows the map when its nodes change, and Refresh reads the deploys again', async () => {
    const server = await openDeploys();
    await selectDeploy('9002');
    expect(qa('#forge-detail [data-forge-node]').map((b) => b.textContent)).toEqual(['nas · layer off']);
    setMap(MAP.nodes.filter((n) => n.id !== 'machine-nas').map((n) => ({ ...n })), MAP.edges);
    await settle();
    expect(q('#forge-detail .hx-forge-notice').textContent).toBe('nas, ghost-node are named in the config but not on the map.');
    const before = server.calls.length;
    await refreshForge();
    expect(server.calls.length).toBe(before + 1);
    expect(server.calls.at(-1).init).toEqual({ cache: 'reload' });
    expect(q('[data-work-ref="deploy:9002"]').getAttribute('aria-pressed')).toBe('true');
  });

  it('when the forge cannot list runs, says why in the list (Forgejo without Actions) and the other lists still work', async () => {
    fakeServer({ answers: { '/api/forge/deploys?limit=100': { status: 501, body: { ok: false, error: 'Forgejo cannot list the Actions runs of owner/name: Actions is off for the repo, or the instance is older than Forgejo 11 (or Gitea 1.24), which cannot list runs. Deploys are not read from it.', code: 'unavailable' } } } });
    mount();
    openForge({ tab: 'pulls' });
    await settle();
    click(tab());
    await settle();
    expect($('forge-notice').hidden).toBe(false);
    expect($('forge-notice').textContent).toContain('Forgejo cannot list the Actions runs of owner/name');
    expect(rows()).toHaveLength(0);
    click(q('[data-forge-kind="pulls"]'));
    expect(rows()).toHaveLength(3);
  });

  it('says there are no deploys when the forge has none', async () => {
    await openDeploys({ deploys: [] });
    expect(q('.hx-forge-empty').textContent).toBe('No deploys to show. They appear here when a workflow runs on GitHub.');
  });

  it('on a phone the deploy\'s sheet takes the list\'s place, and its node button (the sheet expanded first) selects the node', async () => {
    vi.stubGlobal('matchMedia', (query) => ({ matches: /max-width: 767px/.test(query), media: query, addEventListener() {}, removeEventListener() {} }));
    await openDeploys();
    expect(sheetState('forge')).toBe('expanded');
    await selectDeploy('9004');
    expect($('spec-drawer').classList.contains('drawer-open')).toBe(true);
    expect($('forge-panel').classList.contains('forge-open')).toBe(false);
    expandSheet('drawer');
    click(q('[data-forge-node="stack-web"]'));
    await settle();
    expect(state.selectedNode.id).toBe('stack-web');
  });
});

describe('a spec pull request waiting to land on its approval (proposals.approveLands)', () => {
  const FORGE_ON = { type: 'github', url: 'https://github.com', repo: 'owner/name', approveLands: true };
  const landing = { pull: 12, slug: '0013-meals', sha: 'abc1234', by: 'maintainer-one', since: '2026-10-19T11:50:00Z' };
  async function select(n) {
    click(q(`[data-work-ref="pull:${n}"]`));
    await settle();
  }

  it('says "Will land when checks pass" with a Cancel, and Cancel is a POST from the page that stops it', async () => {
    const server = fakeServer({
      answers: { '/api/forge/pulls/12/landing': { body: { ok: true, enabled: true, landing } } },
      posts: { '/api/forge/pulls/12/landing/cancel': { body: { ok: true, cancelled: true, number: 12 } } },
    });
    mount({ forge: FORGE_ON });
    openForge({ tab: 'pulls' });
    await settle();
    await select(12);
    expect(server.urls()).toContain('/api/forge/pulls/12/landing');
    expect(q('[role="status"].hx-forge-notice').textContent).toBe('Will land when checks pass. 0013-meals was approved by maintainer-one 10 minutes ago; it lands at that head only, and a push cancels it.');
    // it is the server's word that the landing is gone now
    server.mock.mockImplementation(async (url, init = {}) => {
      const answer = init.method === 'POST' ? { ok: true, cancelled: true, number: 12 } : /landing$/.test(url) ? { ok: true, enabled: true, landing: null } : { ok: true, at: '2026-10-19T11:58:00.000Z', rate: '', ...DETAIL[12] };
      return { ok: true, status: 200, headers: new Headers(), json: async () => answer };
    });
    q('[data-forge-landing-cancel="12"]').focus();
    click(q('[data-forge-landing-cancel="12"]'));
    await settle();
    const post = server.mock.mock.calls.find(([, init]) => init && init.method === 'POST');
    expect(post[0]).toBe('/api/forge/pulls/12/landing/cancel');
    expect(q('[data-forge-landing-cancel]')).toBeNull();
    // the pressed Cancel is gone: the focus is on the actions' own place, never on the page
    expect(document.activeElement).toBe(q('#forge-detail'));
    expect(q('.hx-forge-notice--ok').textContent).toBe('Pull request #12 will not land on its own. It stays open.');
  });

  it('says why a landing was left open, with no Cancel, while the pull request is still at that head', async () => {
    const at = async (sha) => {
      fakeServer({ answers: { '/api/forge/pulls/12/landing': { body: { ok: true, enabled: true, landing: null, notLanded: { pull: 12, slug: '0013-meals', sha, why: 'lint failed', by: 'maintainer-one', at: '2026-10-19T11:50:00Z' } } } } });
      mount({ forge: FORGE_ON });
      openForge({ tab: 'pulls' });
      await settle();
      await select(12);
      const said = [...document.querySelectorAll('.hx-forge-notice')].map((p) => p.textContent);
      expect(q('[data-forge-landing-cancel]')).toBeNull();
      closeForge({ restoreFocus: false });
      return said;
    };
    expect(await at(DETAIL[12].pull.head.sha)).toContain('0013-meals was approved, but its pull request was not landed: lint failed.');
    expect((await at('0000000')).join()).not.toContain('was not landed');
  });

  it('shows nothing, and asks nothing, with the key off or nothing waiting', async () => {
    const off = fakeServer();
    mount();
    openForge({ tab: 'pulls' });
    await settle();
    await select(12);
    expect(off.urls().some((u) => u.endsWith('/landing'))).toBe(false);
    expect(q('[data-forge-landing-cancel]')).toBeNull();
    closeForge({ restoreFocus: false });
    fakeServer({ answers: { '/api/forge/pulls/12/landing': { body: { ok: true, enabled: true, landing: null } } } });
    mount({ forge: FORGE_ON });
    openForge({ tab: 'pulls' });
    await settle();
    await select(12);
    expect(q('[data-forge-landing-cancel]')).toBeNull();
  });
});

describe('the Work panel: Specs, the Filter chip, the way back', () => {
  it('lists the proposals the Proposals menu lists: title, state pill, the spec and PR, and no summary, counts or scenarios (spec 0015 D3); New idea is at the foot', async () => {
    fakeServer();
    mount();
    openForge();
    await settle();
    const [meals, draft, local, broken] = rows();
    expect(meals.querySelector('.hx-forge-state').textContent).toBe('To decide');
    expect(meals.querySelector('.hx-forge-state').dataset.cornState).toBe('waiting');
    expect(meals.querySelector('.hx-forge-sum')).toBe(null); // the summary is the node panel's
    expect(meals.querySelector('.hx-forge-facts').textContent).toContain('spec 0013PR #12');
    expect(meals.querySelector('.hx-forge-facts').textContent).not.toMatch(/scenario|\+4/);
    expect(draft.querySelector('.hx-forge-state').textContent).toBe('Draft PR');
    expect(draft.querySelector('.hx-forge-facts').textContent).not.toContain('−2');
    expect(local.querySelector('.hx-forge-state').textContent).toBe('Local');
    expect(local.querySelector('.hx-forge-state').dataset.cornState).toBe('draft'); // every state-pill states its state (a proposal only in a checkout is a draft)
    expect(local.querySelector('.hx-forge-facts').textContent).toContain('in worktree w-1');
    expect(broken.querySelector('button')).toBe(null); // one that could not be read opens nothing, and says why
    expect(broken.textContent).toContain('It is not valid JSON.');
    expect($('forge-idea').hidden).toBe(false);
    expect($('forge-filter-chip').hidden).toBe(true); // nothing to filter
    expect($('notes-open').hidden).toBe(true);
  });

  it('a row opens the proposal through the same action as the Proposals menu', async () => {
    const server = fakeServer();
    mount();
    openForge();
    await settle();
    const row = q('[data-action="open-proposal"][data-slug="0013-meals"]');
    expect(row.getAttribute('data-source')).toBe('pull/12');
    expect(row.tagName).toBe('BUTTON');
    // proposal.js listens for `open-proposal` on the page: the panel's rows carry the same action and data
    expect(row.matches('[data-action="open-proposal"][data-slug][data-source]')).toBe(true);
    expect(server.urls()).not.toContain('/proposals/0013-meals.json'); // nothing is opened until it is picked
  });

  it('the Filter chip hides the filters, says how many are on, and Runs has its own two', async () => {
    fakeServer();
    mount();
    openForge({ tab: 'pulls' });
    await settle();
    const chip = $('forge-filter-chip');
    expect([chip.hidden, chip.getAttribute('aria-expanded'), $('forge-filter-box').hidden]).toEqual([false, 'false', true]);
    expect(chip.querySelector('.hx-forge-count').hidden).toBe(true);
    click(chip);
    expect([chip.getAttribute('aria-expanded'), $('forge-filter-box').hidden]).toEqual(['true', false]);
    choose('forge-author', 'maintainer-one');
    expect(chip.querySelector('.hx-forge-count').textContent).toBe('1');
    $('forge-text').value = 'half';
    $('forge-text').dispatchEvent(new Event('input', { bubbles: true }));
    expect(chip.querySelector('.hx-forge-count').textContent).toBe('2');
    expect(chip.getAttribute('aria-label')).toBe('Filter, 2 filters on');
    click(chip);
    expect($('forge-filter-box').hidden).toBe(true);
    expect(chip.querySelector('.hx-forge-count').textContent).toBe('2'); // still on, though out of sight
    click(q('[data-forge-kind="work"]'));
    await settle();
    expect(chip.hidden).toBe(false);
    expect(chip.querySelector('.hx-forge-count').hidden).toBe(true);
    click(chip);
    expect($('forge-work-filters').hidden).toBe(false);
    $('forge-work-agents').checked = true;
    $('forge-work-agents').dispatchEvent(new Event('change', { bubbles: true }));
    expect(chip.querySelector('.hx-forge-count').textContent).toBe('1');
  });

  it('a selection does not replace the list: every tab keeps its lists, and the node panel keeps the piece of work shown', async () => {
    fakeServer();
    mount();
    openForge({ tab: 'pulls' });
    await settle();
    click(q('[data-work-ref="pull:12"]'));
    await settle();
    expect([$('forge-list').hidden, $('forge-bar').hidden, $('notes-open').hidden]).toEqual([false, false, false]);
    expect(q('#forge-detail').getAttribute('data-work-kind')).toBe('pull');
    click($('drawer-back')); // back to the list (spec 0015 D3: the node panel took its place), the pull request still selected
    await settle();
    click(q('[data-forge-kind="issues"]')); // another tab: its own list, the pull request still in the node panel
    await settle();
    expect($('forge-list').hidden).toBe(false);
    expect(q('#forge-detail').getAttribute('data-work-kind')).toBe('pull');
    click(q('[data-forge-kind="work"]'));
    await settle();
    expect([$('forge-list').hidden, $('forge-runs').hidden]).toEqual([false, false]);
    q('[data-forge-kind="pulls"]').focus();
    click(q('[data-forge-kind="pulls"]'));
    await settle();
    expect(document.activeElement).toBe(q('[data-forge-kind="pulls"]')); // a tab changed leaves the focus on the tab
    expect(q('[data-work-ref="pull:12"]').getAttribute('aria-pressed')).toBe('true'); // its row says it is the one shown
    expect($('notes-open').hidden).toBe(false);
  });

  it('hides the account menu\'s Proposals entry, which Specs replaces; without the panel the entry stays', async () => {
    fakeServer();
    expect(mount({ forge: null })).toBe(false);
    expect($('proposal-wrap').hidden).toBe(false);
    mount();
    expect($('proposal-wrap').hidden).toBe(true);
  });

  it('opens on the tab it is asked for, and the toggles of the header (data-action toggle-forge) open and close it', async () => {
    fakeServer();
    mount();
    openForge({ tab: 'deploys' });
    await settle();
    expect(q('[data-forge-kind="deploys"]').getAttribute('aria-pressed')).toBe('true');
    closeForge();
    const toggle = document.createElement('button');
    toggle.dataset.action = 'toggle-forge';
    document.body.append(toggle);
    click(toggle);
    expect($('forge-panel').classList.contains('forge-open')).toBe(true);
    expect(toggle.getAttribute('aria-expanded')).toBe('true');
    click(toggle);
    expect($('forge-panel').classList.contains('forge-open')).toBe(false);
  });
});
