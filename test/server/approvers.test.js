/**
 * @vitest-environment node
 *
 * Spec approvers (server/approvers.js, config `proposals.approvers`), from the outside: a running server, a fake GitHub on loopback with a
 * maintainer, a spec approver who may only read the repo, and a reader who is neither. Held here:
 *
 *   - the approver comes in, reads, and approves: the review counts, the spec lands with a maintainer's sign-in (never the approver's
 *     token, which could not) and the run the config asks for on an approval starts, in the approver's name
 *   - a pull request with one file outside the folders, by its new name or its old, is refused before anything is posted, from what its commit
 *     holds; a new head, or another branch to go into, is not landed on the old approval
 *   - a maintainer's send-back or stopped landing at a head is not an approver's to overrule, through cornfield or by hand
 *   - with no maintainer signed in the landing waits; the approver taken off the list is out at once
 *   - every other write, the tokens and the repo's proxied paths are refused, and a reader who is not listed never comes in
 * No real forge, app or token.
 */
import { describe, it, expect, beforeAll, afterAll, beforeEach, afterEach } from 'vitest';
import fs from 'node:fs';
import { createHash } from 'node:crypto';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
// @ts-expect-error plain JS module, no declarations
import { createCornfieldServer } from '../../server/server.js';
// @ts-expect-error plain JS module, no declarations
import { loadConfig } from '../../core/config.js';
// @ts-expect-error plain JS module, no declarations
import { MAX_APPROVER_COMMITS, MAX_APPROVER_FILES, MAX_APPROVER_TREES, approverMay, approverProblem, isApprover } from '../../server/approvers.js';
// @ts-expect-error plain JS module, no declarations
import { reviewComment, proposalHash } from '../../server/reviews.js';
// @ts-expect-error plain JS module, no declarations
import { ForgeError } from '../../server/forge.js';
import { SAMPLE } from '../helpers.js';
import { fakeForge } from './fake-forge.js';

const ENV = { CORNFIELD_GITHUB_CLIENT_ID: 'test-client-id', CORNFIELD_GITHUB_CLIENT_SECRET: 'not-real', CORNFIELD_SESSION_SECRET: 'x'.repeat(40), CORNFIELD_HOOK_SECRET: 'h'.repeat(40) };
const API = '/api/v3';
const GH = `${API}/repos/owner/name`;
const SLUG = '0040-meals';
const PATH = `docs/specs/proposals/${SLUG}.json`;
const HEAD = `${'a'.repeat(39)}1`;
const TEXT = `${JSON.stringify({ version: 1, title: 'Meals', summary: 'Plan the week.', nodes: { add: [{ id: 'page-meals', label: '/meals', type: 'page', parent: 'app-a' }] } }, null, 2)}\n`;
const PEOPLE = { 'tok-maint': { id: 1001, login: 'maintainer-one', maintain: true }, 'tok-friend': { id: 1005, login: 'approver-five', maintain: false }, 'tok-reader': { id: 1006, login: 'reader-six', maintain: false } };
const NEXT = `${'c'.repeat(39)}2`;
const BASE = 'b'.repeat(40);
const OLD = { 'README.md': 'read me', 'AGENTS.md': 'rules', 'apps/a/server.js': 'run()', 'docs/specs/0001-old.md': 'old', 'docs/guide.md': 'guide' };

/** A repo's files as git keeps them: one tree for each folder, by a sha made from what it holds. A file is its text, or { text, mode, type }. */
function gitTrees() {
  const trees = new Map();
  const sha = (v) => createHash('sha1').update(JSON.stringify(v)).digest('hex');
  const tree = (files) => {
    const here = new Map();
    for (const [name, file] of Object.entries(files)) {
      const at = name.indexOf('/');
      if (at < 0) here.set(name, { path: name, mode: file.mode ?? '100644', type: file.type ?? 'blob', sha: sha(file.text ?? file) });
      else here.set(name.slice(0, at), { ...(here.get(name.slice(0, at)) ?? {}), [name.slice(at + 1)]: file });
    }
    const entries = [...here].map(([name, v]) => (typeof v.sha === 'string' ? v : { path: name, mode: '040000', type: 'tree', sha: tree(v) }));
    const id = sha(entries);
    trees.set(id, entries);
    return id;
  };
  return { trees, commit: (at, files) => trees.set(at, trees.get(tree(files))) };
}
const byLogin = (login) => Object.values(PEOPLE).find((p) => p.login === login);

function raw(port, method, target, { headers = {}, body } = {}) {
  return new Promise((resolve, reject) => {
    const req = http.request({ host: '127.0.0.1', port, method, path: target, headers, agent: false }, (res) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => {
        const text = Buffer.concat(chunks).toString('utf8');
        let json = null;
        try { json = JSON.parse(text); } catch { /* not JSON */ }
        resolve({ status: res.statusCode || 0, headers: res.headers, text, json });
      });
    });
    req.on('error', reject);
    req.end(body);
  });
}
const until = async (what, fn, ms = 8000) => {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (await fn()) return;
    await new Promise((r) => setTimeout(r, 5));
  }
  throw new Error(`timed out waiting for ${what}`);
};

describe('spec approvers', () => {
  let fake;
  let data;
  let srv;
  let proxied;
  let config;
  let world;
  let git;
  let told;
  let hook;
  let timers;
  let clock = Date.parse('2026-11-03T09:00:00Z');

  const dispatch = (key, req) => {
    const at = key.indexOf(' ');
    const [method, target] = [key.slice(0, at), key.slice(at + 1)];
    if (key === 'POST /login/oauth/access_token') return { body: { access_token: `tok-${new URLSearchParams(req.body).get('code')}`, token_type: 'bearer' } };
    if (key === 'DELETE /api/v3/applications/test-client-id/token') return { status: 204 };
    const me = PEOPLE[String(req.headers.authorization || '').replace(/^Bearer /, '')];
    if (!me) return { status: 401, body: { message: 'Bad credentials' } };
    if (key === `GET ${API}/user`) return { body: { login: me.login, id: me.id } };
    if (!target.startsWith(GH)) return { status: 404, body: { message: 'Not Found' } };
    const url = new URL(target.slice(GH.length) || '/', 'http://x');
    const p = decodeURIComponent(url.pathname);
    if (method === 'GET' && p === '/') return { body: { id: 1, full_name: 'owner/name', default_branch: 'main', permissions: { admin: false, maintain: me.maintain, push: me.maintain, triage: me.maintain, pull: true } } };
    // The forge tells only a maintainer what somebody else may do, and only a maintainer merges
    const who = /^\/collaborators\/([^/]+)\/permission$/.exec(p);
    if (who) return me.maintain ? { body: { permission: 'read', role_name: byLogin(who[1])?.maintain ? 'maintain' : 'read', user: { login: who[1] } } } : { status: 403, body: { message: 'Must have push access' } };
    if (method === 'PUT' && p === '/pulls/40/merge') {
      if (!me.maintain || world.refuse) return { status: 403, body: { message: 'Forbidden' } };
      world.merges.push({ as: me.login, ...JSON.parse(req.body) });
      Object.assign(world.pull, { state: 'closed', merged_at: new Date(clock).toISOString() });
      return { body: { sha: 'f'.repeat(40), merged: true } };
    }
    if (method === 'GET' && p === '/pulls/40') return { body: { ...world.pull, mergeable_state: 'clean' } };
    if (method === 'GET' && p === '/pulls') return { body: world.pull.state === 'open' ? [world.pull] : [] };
    if (method === 'GET' && p === '/pulls/40/files') return { body: [{ filename: PATH, status: 'added' }] };
    // What the pull request holds is read from its commit, wherever its own list of files stands
    if (method === 'GET' && p.startsWith('/compare/')) { const commits = p.endsWith(`...${BASE}`) ? [] : world.commits ?? [[p.split('...')[1], BASE]]; return { body: { base_commit: { sha: world.main }, total_commits: world.total ?? commits.length, commits: commits.map(([sha, ...parents]) => ({ sha, parents: parents.map((s) => ({ sha: s })) })) } }; }
    const tree = /^\/git\/trees\/([0-9a-f]+)$/.exec(p);
    if (method === 'GET' && tree) return git.trees.has(tree[1]) ? { body: { sha: tree[1], tree: git.trees.get(tree[1]), truncated: world.cut === true } } : { status: 404, body: { message: 'Not Found' } };
    if (method === 'GET' && p === '/issues/40/comments') return { body: world.comments };
    if (method === 'POST' && p === '/issues/40/comments') {
      const c = { id: 9100 + world.comments.length, user: { login: me.login, html_url: `https://github.example.com/${me.login}` }, body: JSON.parse(req.body).body, html_url: 'https://github.example.com/c', created_at: new Date(clock).toISOString(), updated_at: new Date(clock).toISOString() };
      world.comments.push(c);
      return { status: 201, body: c };
    }
    if (method === 'GET' && p === `/contents/${PATH}`) return { headers: { 'content-type': 'application/vnd.github.raw; charset=utf-8' }, body: TEXT };
    if (method === 'GET' && /\/check-runs$/.test(p)) return { body: { check_runs: world.checks } };
    if (method === 'GET' && /^\/commits\/[0-9a-f]+\/status$/.test(p)) return { body: { statuses: [] } };
    if (method === 'GET') return { body: [] };
    return { status: 404, body: { message: 'Not Found' } };
  };
  const listen = (server) => new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve(server.address().port)));
  const signIn = async (code) => {
    const started = await raw(srv.port, 'GET', '/auth/start');
    const stateCookie = started.headers['set-cookie'].find((c) => c.startsWith('cornfield-oauth=')).split(';')[0];
    const back = await raw(srv.port, 'GET', `/auth/callback?code=${code}&state=${new URL(started.headers.location).searchParams.get('state')}`, { headers: { cookie: stateCookie } });
    expect(back.status, back.text).toBe(303);
    return back.headers['set-cookie'].find((c) => c.startsWith('cornfield=')).split(';')[0];
  };
  const ask = (cookie, method, target, body) => {
    const text = body === undefined ? undefined : JSON.stringify(body);
    return raw(srv.port, method, target, { headers: { cookie, origin: `http://127.0.0.1:${srv.port}`, 'sec-fetch-site': 'same-origin', ...(text ? { 'content-type': 'application/json', 'content-length': String(Buffer.byteLength(text)) } : {}) }, body: text });
  };
  const REVIEW = `/proposals/${SLUG}/review?source=pull%2F40`;
  const approve = (cookie) => { clock += 60_000; return ask(cookie, 'PUT', REVIEW, { verdict: 'approved', note: '', edits: [] }); };
  const query = (sql) => {
    const d = new DatabaseSync(path.join(data, 'cornfield.db'), { readOnly: true });
    try { return d.prepare(sql).all(); } finally { d.close(); }
  };
  /** What the head (or another commit) holds: the base, the spec's own files, and `more`; null takes a file away */
  const holds = (more = {}, at = HEAD) => git.commit(at, Object.fromEntries(Object.entries({ ...OLD, [PATH]: TEXT, 'docs/specs/0040-meals.md': 'the spec', 'docs/ui/0040-meals.html': '<p>', ...more }).filter(([, v]) => v !== null)));
  const wait = () => { world.checks = [{ id: 1, name: 'test', status: 'in_progress', conclusion: null }]; };
  const pass = () => { world.checks = [{ id: 1, name: 'test', status: 'completed', conclusion: 'success' }]; };
  const sendBack = (cookie) => { clock += 60_000; return ask(cookie, 'PUT', REVIEW, { verdict: 'notes', note: 'Not yet.', edits: [] }); };
  /** A landing of the approver's is over once its note is on the pull request; a test that ends before that would leave it to the next one's world */
  const noted = () => until('the note', () => world.comments.some((c) => /^Landed on the approval of approver-five/.test(c.body)));
  /** An approval the approver wrote as a comment on the forge, not through cornfield */
  const byHand = () => ({ id: 9500 + world.comments.length, user: { login: 'approver-five', id: 1005, html_url: 'https://github.example.com/approver-five' }, body: reviewComment(SLUG, { verdict: 'approved', note: '', edits: [], proposal: proposalHash(TEXT), mockups: [] }, { login: 'approver-five' }), html_url: 'https://github.example.com/c', created_at: new Date(clock).toISOString(), updated_at: new Date(clock).toISOString() });
  const fire = () => { for (const t of timers.filter((x) => !x.done)) { t.done = true; t.fn(); } };
  const open = async () => {
    const server = createCornfieldServer(config, { env: ENV, now: () => clock, landTimer: { setTimeout: (fn) => { const t = { fn, done: false }; timers.push(t); return t; }, clearTimeout: (t) => { if (t) t.done = true; } } });
    srv = { port: await listen(server), close: () => new Promise((resolve) => { server.closeAllConnections(); server.close(() => resolve(undefined)); }) };
  };

  beforeAll(async () => {
    fake = await fakeForge(new Proxy({}, { get: (_, key) => (typeof key === 'string' ? (req) => dispatch(key, req) : undefined) }));
    proxied = http.createServer((req, res) => res.end('the repo\'s own api'));
    proxied.port = await listen(proxied);
    hook = http.createServer((req, res) => { let t = ''; req.on('data', (c) => { t += c; }); req.on('end', () => { told.push(JSON.parse(t)); res.end(); }); });
    hook.port = await listen(hook);
  });
  afterAll(async () => { await fake.close(); proxied.close(); hook.close(); });
  beforeEach(async () => {
    clock += 60 * 60_000;
    timers = [];
    world = {
      pull: { number: 40, title: 'Meals spec', state: 'open', draft: false, user: { login: 'agent-four', html_url: 'https://github.example.com/agent-four' }, labels: [], head: { ref: 'spec/meals', sha: HEAD }, base: { ref: 'main', sha: 'b'.repeat(40) }, html_url: 'https://github.example.com/owner/name/pull/40', body: '', created_at: '2026-11-01T09:00:00Z', updated_at: '2026-11-01T09:00:00Z', merged_at: null },
      main: BASE, comments: [], merges: [], checks: [{ id: 1, name: 'test', status: 'completed', conclusion: 'success' }],
    };
    told = [];
    git = gitTrees();
    git.commit(BASE, OLD);
    holds();
    data = fs.mkdtempSync(path.join(os.tmpdir(), 'cornfield-approvers-'));
    config = await loadConfig(SAMPLE, { env: { CORNFIELD_DATA: data } });
    Object.assign(config, { forge: { type: 'github', url: fake.url, repo: 'owner/name' }, publicUrl: 'http://127.0.0.1:3350', approveLands: true, approvers: { logins: ['Approver-Five'], paths: ['docs/specs', 'docs/ui'], builds: true }, proxy: { '/api/': `http://127.0.0.1:${proxied.port}` } });
    config.hooks = [{ url: `http://127.0.0.1:${hook.port}/`, events: ['spec.approved', 'spec.sentBack', 'pr.landed'] }];
    config.agents = { ...config.agents, transport: 'pull', on: { 'spec.approved': { kind: 'code' } } };
    await open();
  });
  afterEach(async () => { await srv.close(); fs.rmSync(data, { recursive: true, force: true }); });

  it('an approval by an approver counts, lands with a maintainer\'s sign-in, and starts the run', async () => {
    await signIn('maint');
    const friend = await signIn('friend');
    expect((await ask(friend, 'GET', '/auth/me')).json).toMatchObject({ login: 'approver-five', admin: false, approver: true });
    expect((await ask(friend, 'GET', '/proposals')).status).toBe(200);
    const res = await approve(friend);
    expect(res.status, res.text).toBe(200);
    await until('the merge', () => world.merges.length === 1);
    expect(world.merges[0]).toMatchObject({ as: 'maintainer-one', sha: HEAD });
    expect(world.comments[0].user.login).toBe('approver-five');
    await until('the run', () => query('SELECT * FROM runs').length === 1);
    expect(JSON.parse(String(query('SELECT request FROM runs')[0].request))).toMatchObject({ requestedBy: 'approver-five', kind: 'code', trigger: { event: 'spec.approved', by: 'approver-five' } });
    await until('the merge row', () => query("SELECT * FROM actions WHERE action = 'merge'").length === 1);
    const row = query("SELECT * FROM actions WHERE action = 'merge'")[0];
    expect(row.login).toBe('approver-five');
    expect(JSON.parse(String(row.request))).toMatchObject({ via: 'approval', landedAs: 'maintainer-one' });
    // The pull request says whose decision it was
    await noted();
    expect(world.comments.at(-1).user.login).toBe('approver-five');
    // Whoever listens outside is told it was not a maintainer's decision
    await until('the hooks', () => told.length === 2);
    for (const event of ['spec.approved', 'pr.landed']) expect(told.find((t) => t.event === event)).toMatchObject({ actor: 'approver-five', byApprover: true, builds: true });
  });

  it.each([
    ['a code file', { 'apps/a/server.js': 'other()' }, 'apps/'],
    ['a file at the top', { 'server.js': 'x' }, 'server.js'],
    ['a file moved in from outside', { 'AGENTS.md': null, 'docs/specs/x.md': 'rules' }, 'AGENTS.md'],
    ['a folder that only starts the same', { 'docs/specs-old/x.md': 'x' }, 'docs/specs-old/'],
    ['a file beside the folders', { 'docs/guide.md': 'other' }, 'docs/guide.md'],
    ['a link inside the folders', { 'docs/ui/0040-meals.html': { text: '../../.env', mode: '120000' } }, 'docs/ui/0040-meals.html'],
    ['a submodule inside the folders', { 'docs/ui/kit.html': { text: 'x', mode: '160000', type: 'commit' } }, 'docs/ui/kit.html'],
    ['a program inside the folders', { 'docs/ui/run.html': { text: 'x', mode: '100755' } }, 'docs/ui/run.html'],
    ['a kind of file that is no document', { 'docs/ui/x.js': 'x' }, 'docs/ui/x.js'],
    ['agents\' instructions inside the folders', { 'docs/specs/x/claude.md': 'x' }, 'docs/specs/x/claude.md'],
    ['more files than anyone reads', Object.fromEntries(Array.from({ length: MAX_APPROVER_FILES + 1 }, (_, i) => [`docs/ui/${i}.html`, 'x'])), 'more than'],
  ])('a pull request with %s is a maintainer\'s to approve; the approver may still send it back', async (_, more, named) => {
    const maint = await signIn('maint');
    const friend = await signIn('friend');
    holds(more);
    const res = await approve(friend);
    expect(res.status).toBe(403);
    expect(res.text).toContain(named);
    expect(world.comments).toEqual([]);
    expect((await sendBack(friend)).status).toBe(200);
    expect(world.merges).toEqual([]);
    expect((await approve(maint)).status).toBe(200);
    await until('the merge', () => world.merges.length === 1);
  });

  it('a list of files that is not whole, or a pull request into another branch, is a maintainer\'s to approve', async () => {
    await signIn('maint');
    const friend = await signIn('friend');
    world.cut = true;
    expect((await approve(friend)).status).toBe(403);
    world.cut = false;
    world.pull.base = { ref: 'release', sha: BASE };
    const res = await approve(friend);
    expect(res.status).toBe(403);
    expect(res.text).toContain('goes into release, not main');
    expect(world.comments).toEqual([]);
  });

  it.each([
    ['a merge commit', { commits: [[HEAD, NEXT, BASE], [NEXT, BASE]] }, 'holds a merge commit'],
    ['a commit in the middle that changes a file outside, undone by the next', { commits: [[HEAD, NEXT], [NEXT, BASE]], next: { 'apps/a/server.js': 'other()' } }, 'apps/'],
    ['a commit in the middle that adds a file outside, taken out by the next', { commits: [[HEAD, NEXT], [NEXT, BASE]], next: { 'server.js': 'x' } }, 'server.js'],
    ['too many commits', { commits: [[HEAD, BASE]], total: MAX_APPROVER_COMMITS + 1 }, 'more than 50 commits'],
    ['commits the forge did not list', { commits: [[HEAD, BASE]], total: 2 }, 'for certain'],
    ['commits that are not one line', { commits: [[HEAD, BASE], [NEXT, BASE]] }, 'for certain'],
    ['no commit the default branch has below it', { commits: [[HEAD]] }, 'for certain'],
    ['a file the default branch has moved since', { more: { 'docs/specs/0001-old.md': 'new words' }, main: { 'docs/specs/0001-old.md': null, 'apps/old.md': 'old' } }, 'moved or removed'],
    ['a folder the default branch has removed since', { more: { 'docs/specs/0002-new.md': 'x' }, main: { 'docs/specs/0001-old.md': null } }, 'moved or removed'],
  ])('a pull request with %s is a maintainer\'s to approve', async (_, { commits, total, next, more, main }, named) => {
    await signIn('maint');
    const friend = await signIn('friend');
    Object.assign(world, { commits, total });
    if (next) holds(next, NEXT);
    if (more) holds(more);
    if (main) { world.main = 'e'.repeat(40); git.commit(world.main, Object.fromEntries(Object.entries({ ...OLD, ...main }).filter(([, v]) => v !== null))); }
    const res = await approve(friend);
    expect(res.status, res.text).toBe(403);
    expect(res.text).toContain(named);
    expect(world.comments).toEqual([]);
  });

  it('several commits, each a document, are theirs, also behind a default branch that moved on elsewhere', async () => {
    await signIn('maint');
    const friend = await signIn('friend');
    world.commits = [[HEAD, NEXT], [NEXT, BASE]];
    holds({ 'docs/specs/0040-meals.md': 'a first draft' }, NEXT);
    world.main = 'e'.repeat(40);
    git.commit(world.main, { ...OLD, 'apps/a/server.js': 'newer()' });
    expect((await approve(friend)).status).toBe(200);
    await until('the merge', () => world.merges.length === 1);
    await noted();
  });

  it('an approver\'s own edited comment hides no maintainer\'s approval', async () => {
    const maint = await signIn('maint');
    wait();
    expect((await approve(maint)).status).toBe(200);
    clock += 60_000;
    world.comments.push({ ...byHand(), updated_at: new Date(clock + 600_000).toISOString() });
    expect((await ask(maint, 'GET', REVIEW)).json).toMatchObject({ verdict: 'approved', by: 'maintainer-one' });
  });

  it('with `builds` off the approval lands the spec and starts no run; a maintainer\'s of the same head still does', async () => {
    config.approvers.builds = false;
    const maint = await signIn('maint');
    const friend = await signIn('friend');
    wait();
    expect((await approve(friend)).status).toBe(200);
    await until('the skipped trigger', () => query("SELECT * FROM actions WHERE action = 'trigger-skipped' AND login = 'approver-five'").some((r) => /approver/.test(String(r.answer))));
    expect(query('SELECT * FROM runs')).toEqual([]);
    await until('the hook', () => told.length === 1);
    expect(told[0]).toMatchObject({ event: 'spec.approved', byApprover: true, builds: false });
    expect((await approve(maint)).status).toBe(200);
    await until('the run', () => query('SELECT * FROM runs').length === 1);
    expect(JSON.parse(String(query('SELECT request FROM runs')[0].request)).requestedBy).toBe('maintainer-one');
    await until('the second hook', () => told.length === 2);
    expect(told[1]).not.toHaveProperty('byApprover');
  });

  it('a new head after the approval is not landed, and one that goes elsewhere is not either', async () => {
    await signIn('maint');
    const friend = await signIn('friend');
    wait();
    expect((await approve(friend)).status).toBe(200);
    await until('the wait', () => timers.some((t) => !t.done));
    holds({ 'server.js': 'x' }, NEXT);
    world.pull.head = { ref: 'spec/meals', sha: NEXT };
    pass();
    fire();
    await until('the cancel', () => world.comments.some((c) => c.body.includes('a push after approval')));
    expect((await approve(friend)).status).toBe(403);

    holds({}, NEXT);
    wait();
    expect((await approve(friend)).status).toBe(200);
    await until('the next wait', () => timers.some((t) => !t.done));
    world.pull.base = { ref: 'release', sha: BASE };
    pass();
    fire();
    await until('left open', () => world.comments.some((c) => c.body.includes('goes into release, not main')));
    expect(world.merges).toEqual([]);
  });

  it('a maintainer\'s send-back stands against an approver at the same head, until the head changes or a maintainer approves', async () => {
    const maint = await signIn('maint');
    const friend = await signIn('friend');
    wait();
    expect((await sendBack(maint)).status).toBe(200);
    const res = await approve(friend);
    expect(res.status).toBe(409);
    expect(res.text).toContain('maintainer-one sent 0040-meals back');
    // Written by hand on the forge it does not count either
    clock += 60_000;
    world.comments.push(byHand());
    expect((await ask(friend, 'GET', REVIEW)).json).toMatchObject({ verdict: 'notes', by: 'maintainer-one' });
    holds({}, NEXT);
    world.pull.head = { ref: 'spec/meals', sha: NEXT };
    expect((await ask(friend, 'GET', REVIEW)).json).toMatchObject({ verdict: 'approved', by: 'approver-five' });
    expect((await sendBack(maint)).status).toBe(200);
    expect((await approve(friend)).status).toBe(409);
    expect((await approve(maint)).status).toBe(200);
  });

  it('a landing a maintainer stopped is not started again by an approver, after a restart either', async () => {
    const maint = await signIn('maint');
    const friend = await signIn('friend');
    wait();
    expect((await approve(friend)).status).toBe(200);
    await until('the wait', () => timers.some((t) => !t.done));
    clock += 60_000;
    expect((await ask(maint, 'POST', '/api/forge/pulls/40/landing/cancel', {})).status).toBe(200);
    expect((await approve(friend)).status).toBe(409);
    await srv.close();
    await open();
    const again = await approve(friend);
    expect(again.status).toBe(409);
    expect(again.text).toContain('stopped the landing');
    pass();
    expect((await approve(maint)).status).toBe(200);
    await until('the merge', () => world.merges.length === 1);
  });

  it('an approval written by hand on the forge counts only while the pull request is an approver\'s to approve', async () => {
    const maint = await signIn('maint');
    world.comments.push(byHand());
    expect((await ask(maint, 'GET', REVIEW)).json).toMatchObject({ verdict: 'approved', by: 'approver-five' });
    holds({ 'apps/a/server.js': 'other()' }, NEXT);
    world.pull.head = { ref: 'spec/meals', sha: NEXT };
    expect((await ask(maint, 'GET', REVIEW)).status).toBe(404);
  });

  it('waits while no maintainer is signed in, and lands once one is', async () => {
    const maint = await signIn('maint');
    const friend = await signIn('friend');
    world.checks = [{ id: 1, name: 'test', status: 'in_progress', conclusion: null }];
    expect((await approve(friend)).status).toBe(200);
    await until('the wait', () => timers.some((t) => !t.done));
    await ask(maint, 'POST', '/auth/sign-out');
    world.checks = [{ id: 1, name: 'test', status: 'completed', conclusion: 'success' }];
    fire();
    await until('the next wait', () => timers.some((t) => !t.done));
    expect(world.merges).toEqual([]);
    await signIn('maint');
    fire();
    await until('the merge', () => world.merges.length === 1);
    await noted();
  });

  it('a merge the forge refuses the maintainer says whose sign-in it was', async () => {
    await signIn('maint');
    const friend = await signIn('friend');
    world.refuse = true;
    expect((await approve(friend)).status).toBe(200);
    await until('left open', () => world.comments.some((c) => c.body.includes('with the sign-in of maintainer-one')));
    expect(world.merges).toEqual([]);
  });

  it('the unpushed drafts in the worktrees are the maintainers\' to see', async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'cornfield-approvers-repo-'));
    try {
      fs.cpSync(SAMPLE, root, { recursive: true });
      const draft = path.join(root, 'trees', 'one', 'docs', 'specs', 'proposals');
      fs.mkdirSync(draft, { recursive: true });
      fs.writeFileSync(path.join(draft, '0099-draft.json'), TEXT);
      await srv.close();
      Object.assign(config, { root, worktrees: 'trees' });
      await open();
      const maint = await signIn('maint');
      const friend = await signIn('friend');
      const names = async (who) => (await ask(who, 'GET', '/proposals')).json.map((p) => p.slug);
      expect(await names(maint)).toContain('0099-draft');
      expect(await names(friend)).toContain(SLUG);
      expect(await names(friend)).not.toContain('0099-draft');
      for (const [who, status] of [[maint, 200], [friend, 404]]) for (const file of ['0099-draft.json', '0099-draft/mockups']) expect((await ask(who, 'GET', `/proposals/${file}`)).status, file).toBe(status);
    } finally { fs.rmSync(root, { recursive: true, force: true }); }
  });

  it('nothing else is an approver\'s: no merge, no run, no token, no proxied path', async () => {
    await signIn('maint');
    const friend = await signIn('friend');
    for (const [method, target, body] of [['POST', '/api/forge/pulls/40/merge', { sha: HEAD }], ['POST', '/api/forge/pulls/40/build', {}], ['POST', '/api/agent-runs', { kind: 'code', refs: { issue: 1 } }], ['POST', '/api/forge/pulls/40/landing/cancel', {}],
      ['POST', '/api/review-tokens', { label: 'x' }], ['GET', '/api/review-tokens'], ['GET', '/api/agent-tokens'], ['GET', '/api/runner-tokens'], ['GET', '/api/v1/tasks'], ['GET', '/api/agent-runs'], ['GET', '/cornfield/house.json'], ['GET', '/topology.cloud.json'], ['GET', '/api/forge/work'], ['POST', '/api/v1/tasks', {}], ['DELETE', REVIEW]]) {
      const res = await ask(friend, method, target, body);
      expect(res.status, `${method} ${target}`).toBe(403);
      expect(res.text).not.toContain('own api');
    }
    for (const target of ['/', '/topology.json', '/cornfield/config.json', '/proposals', `/proposals/${SLUG}.json`, `/proposals/${SLUG}/decision?source=pull%2F40`, '/api/forge/pulls', '/api/forge/pulls/40/landing', '/api/forge/issues']) expect((await ask(friend, 'GET', target)).status, target).toBe(200);
    expect(world.merges).toEqual([]);
    expect(world.comments).toEqual([]);
  });

  it('a reader who is not listed never comes in, and one taken off the list is out at once', async () => {
    const reader = await signIn('reader');
    expect((await ask(reader, 'GET', '/proposals')).status).toBe(403);
    const friend = await signIn('friend');
    expect((await ask(friend, 'GET', '/proposals')).status).toBe(200);
    await srv.close();
    config.approvers = null;
    await open();
    expect((await ask(friend, 'GET', '/proposals')).status).toBe(403);
    expect((await approve(friend)).status).toBe(403);
    expect(world.comments).toEqual([]);
  });
});

describe('the rules on their own', () => {
  it('an approver is listed, and let into the repo now', () => {
    expect(isApprover(['Sam'], 'sam', 'read')).toBe(true);
    for (const [login, permission] of [['sam', 'none'], ['sam', ''], ['sam', undefined], ['sammy', 'read']]) expect(isApprover(['Sam'], login, permission)).toBe(false);
    expect(isApprover(undefined, 'sam', 'read')).toBe(false);
  });
  it('an approver listed with an id is that account only', () => {
    const listed = [{ login: 'Sam', id: 12 }];
    expect(isApprover(listed, 'sam', 'read', '12')).toBe(true);
    for (const [login, id] of [['sam', 13], ['sam', null], ['other', 12]]) expect(isApprover(listed, login, 'read', id)).toBe(false);
  });
  it('a pull request that changes nothing, or that cannot be compared, is not theirs; trouble at the forge is no answer', async () => {
    const pull = { base: { ref: 'main' }, mergedAt: null };
    const forge = { approverRules: { paths: ['docs/specs/'] }, defaultBranch: async () => 'main', ahead: async () => ({ tip: 'a', total: 1, commits: [{ sha: 'b', parents: ['a'] }] }), tree: async () => [] };
    expect(await approverProblem(forge, 1, 'b', pull)).toBe('changes no files');
    expect(await approverProblem({ ...forge, ahead: async () => null }, 1, 'b', pull)).toMatch(/cannot be compared/);
    // A folder that names something twice; one that never ends
    const blob = (name, sha) => ({ name, type: 'blob', mode: '100644', sha });
    expect(await approverProblem({ ...forge, tree: async (sha) => (sha === 'a' ? [blob('x', '1')] : [blob('x', '2'), blob('x', '1')]) }, 1, 'b', pull)).toMatch(/cannot be compared/);
    let asked = 0;
    const deep = async (sha) => { asked++; return [{ name: sha === 'a' || sha === 'b' ? 'docs' : asked < 5 ? 'specs' : 'more', type: 'tree', mode: '040000', sha: `${sha}+` }]; };
    expect(await approverProblem({ ...forge, tree: deep }, 1, 'b', pull)).toMatch(/cannot be compared/);
    expect(asked).toBe(MAX_APPROVER_TREES);
    const fails = (code) => ({ ...forge, tree: async () => { throw new ForgeError('no', { code }); } });
    expect(await approverProblem(fails('too-large'), 1, 'b', pull)).toMatch(/cannot be compared/);
    await expect(approverProblem(fails('unavailable'), 1, 'b', pull)).rejects.toThrow('no');
    // Landed: the forge's own list, which nothing changes any more, by the new name and the old
    const landed = (files) => approverProblem({ ...forge, pullFiles: async () => files }, 1, 'b', { ...pull, mergedAt: '2026-11-03T09:00:00Z' });
    expect(await landed([{ path: 'docs/specs/a.md', previousPath: null }])).toBe(null);
    expect(await landed([{ path: 'docs/specs/a.md', previousPath: 'AGENTS.md' }])).toContain('AGENTS.md');
  });
  it('a line of commits starts at one the default branch has, and at its newest where the repo rebases', async () => {
    const pull = { base: { ref: 'main' }, mergedAt: null };
    const files = { a: [], c1: ['docs'], c2: ['docs', 'more'], tip: ['x'] };
    const tree = async (sha) => (files[sha] ? [{ name: 'docs', type: 'tree', mode: '040000', sha: `${sha}/docs` }] : sha.endsWith('/docs') ? [{ name: 'specs', type: 'tree', mode: '040000', sha: sha.replace('/docs', '/specs') }] : files[sha.split('/')[0]].filter((n) => n !== 'x').map((n) => ({ name: `${n}.md`, type: 'blob', mode: '100644', sha: `${n}1` })));
    const line = { tip: 'tip', total: 2, commits: [{ sha: 'c2', parents: ['c1'] }, { sha: 'c1', parents: ['a'] }] };
    const forge = (mergeMethod, start, tip = 'tip') => ({ approverRules: { paths: ['docs/specs'], mergeMethod }, defaultBranch: async () => 'main', ahead: async (_, sha) => (sha === 'c2' ? { ...line, tip } : { tip, total: start, commits: [] }), tree });
    for (const method of [undefined, 'merge', 'squash', 'fast-forward-only']) expect(await approverProblem(forge(method, 0), 1, 'c2', pull), method).toBe(null);
    expect(await approverProblem(forge('rebase', 0), 1, 'c2', pull)).toBe('is behind main (rebase it first)');
    expect(await approverProblem(forge('rebase', 0, 'a'), 1, 'c2', pull)).toBe(null);
    for (const start of [1, null]) expect(await approverProblem(forge('merge', start), 1, 'c2', pull)).toMatch(/cannot be compared/);
  });
  it('the one write is a review', () => {
    expect(approverMay('PUT', '/proposals/0001-a/review')).toBe(true);
    for (const [m, p] of [['POST', '/proposals/0001-a/review'], ['PUT', '/proposals/0001-a/review/x'], ['PUT', '/api/x'], ['GET', '/api/runner-tokens/3'], ['GET', '/a/route/added/later'], ['GET', '/topology-fixture.json'], ['OPTIONS', '/']]) expect(approverMay(m, p), `${m} ${p}`).toBe(false);
  });
});
