/**
 * @vitest-environment node
 *
 * Spec approvers (server/approvers.js, config `proposals.approvers`), from the outside: a running server, a fake GitHub on loopback with a
 * maintainer, a spec approver who may only read the repo, and a reader who is neither. Held here:
 *
 *   - the approver comes in, reads, and approves: the review counts, the spec lands with a maintainer's sign-in (never the approver's
 *     token, which could not) and the run the config asks for on an approval starts, in the approver's name
 *   - a pull request with one file outside the folders, by its new name or its old, is refused before anything is posted; one that gains
 *     such a file after the approval is not landed
 *   - with no maintainer signed in the landing waits; the approver taken off the list is out at once
 *   - every other write, the tokens and the repo's proxied paths are refused, and a reader who is not listed never comes in
 * No real forge, app or token.
 */
import { describe, it, expect, beforeAll, afterAll, beforeEach, afterEach } from 'vitest';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
// @ts-expect-error plain JS module, no declarations
import { createCornfieldServer } from '../../server/server.js';
// @ts-expect-error plain JS module, no declarations
import { loadConfig } from '../../core/config.js';
// @ts-expect-error plain JS module, no declarations
import { approverMay, isApprover, outsideFiles } from '../../server/approvers.js';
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
    if (method === 'GET' && p === '/') return { body: { id: 1, full_name: 'owner/name', permissions: { admin: false, maintain: me.maintain, push: me.maintain, triage: me.maintain, pull: true } } };
    // The forge tells only a maintainer what somebody else may do, and only a maintainer merges
    const who = /^\/collaborators\/([^/]+)\/permission$/.exec(p);
    if (who) return me.maintain ? { body: { permission: 'read', role_name: byLogin(who[1])?.maintain ? 'maintain' : 'read', user: { login: who[1] } } } : { status: 403, body: { message: 'Must have push access' } };
    if (method === 'PUT' && p === '/pulls/40/merge') {
      if (!me.maintain) return { status: 403, body: { message: 'Forbidden' } };
      world.merges.push({ as: me.login, ...JSON.parse(req.body) });
      Object.assign(world.pull, { state: 'closed', merged_at: new Date(clock).toISOString() });
      return { body: { sha: 'f'.repeat(40), merged: true } };
    }
    if (method === 'GET' && p === '/pulls/40') return { body: { ...world.pull, mergeable_state: 'clean' } };
    if (method === 'GET' && p === '/pulls') return { body: world.pull.state === 'open' ? [world.pull] : [] };
    if (method === 'GET' && p === '/pulls/40/files') return { body: [{ filename: PATH, status: 'added' }, ...world.files] };
    if (method === 'GET' && p === '/issues/40/comments') return { body: world.comments };
    if (method === 'POST' && p === '/issues/40/comments') {
      const c = { id: 9100 + world.comments.length, user: { login: me.login, html_url: `https://github.example.com/${me.login}` }, body: JSON.parse(req.body).body, html_url: 'https://github.example.com/c', created_at: new Date(clock).toISOString(), updated_at: new Date(clock).toISOString() };
      world.comments.push(c);
      return { status: 201, body: c };
    }
    if (method === 'GET' && p === `/contents/${PATH}`) return { headers: { 'content-type': 'application/vnd.github.raw; charset=utf-8' }, body: TEXT };
    if (method === 'GET' && p.startsWith('/contents/') && url.searchParams.get('ref') === HEAD) return { body: [{ filename: PATH }, ...world.files].map((f) => f.filename).filter((f) => f.slice(0, f.lastIndexOf('/')) === p.slice('/contents/'.length)).map((f) => ({ path: f, type: world.links.includes(f) ? 'symlink' : 'file' })) };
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
  /** A landing of the approver's is over once its note is on the pull request; a test that ends before that would leave it to the next one's world */
  const noted = () => until('the note', () => world.comments.some((c) => /^Landed on the approval of approver-five/.test(c.body)));
  const fire = () => { for (const t of timers.filter((x) => !x.done)) { t.done = true; t.fn(); } };
  const open = async () => {
    const server = createCornfieldServer(config, { env: ENV, now: () => clock, landTimer: { setTimeout: (fn) => { const t = { fn, done: false }; timers.push(t); return t; }, clearTimeout: (t) => { if (t) t.done = true; } } });
    srv = { port: await listen(server), close: () => new Promise((resolve) => { server.closeAllConnections(); server.close(() => resolve(undefined)); }) };
  };

  beforeAll(async () => {
    fake = await fakeForge(new Proxy({}, { get: (_, key) => (typeof key === 'string' ? (req) => dispatch(key, req) : undefined) }));
    proxied = http.createServer((req, res) => res.end('the repo\'s own api'));
    proxied.port = await listen(proxied);
  });
  afterAll(async () => { await fake.close(); proxied.close(); });
  beforeEach(async () => {
    clock += 60 * 60_000;
    timers = [];
    world = {
      pull: { number: 40, title: 'Meals spec', state: 'open', draft: false, user: { login: 'agent-four', html_url: 'https://github.example.com/agent-four' }, labels: [], head: { ref: 'spec/meals', sha: HEAD }, base: { ref: 'main', sha: 'b'.repeat(40) }, html_url: 'https://github.example.com/owner/name/pull/40', body: '', created_at: '2026-11-01T09:00:00Z', updated_at: '2026-11-01T09:00:00Z', merged_at: null },
      files: [{ filename: 'docs/specs/0040-meals.md', status: 'added' }, { filename: 'docs/ui/0040-meals.html', status: 'added' }],
      links: [], comments: [], merges: [], checks: [{ id: 1, name: 'test', status: 'completed', conclusion: 'success' }],
    };
    data = fs.mkdtempSync(path.join(os.tmpdir(), 'cornfield-approvers-'));
    config = await loadConfig(SAMPLE, { env: { CORNFIELD_DATA: data } });
    Object.assign(config, { forge: { type: 'github', url: fake.url, repo: 'owner/name' }, publicUrl: 'http://127.0.0.1:3350', approveLands: true, approvers: { logins: ['Approver-Five'], paths: ['docs/specs', 'docs/ui'], builds: true }, proxy: { '/api/': `http://127.0.0.1:${proxied.port}` } });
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
  });

  it.each([
    ['a code file', { filename: 'apps/a/server.js', status: 'modified' }, 'apps/a/server.js'],
    ['a file moved in from outside', { filename: 'docs/specs/x.md', previous_filename: 'AGENTS.md', status: 'renamed' }, 'AGENTS.md'],
    ['a folder that only starts the same', { filename: 'docs/specs-old/x.md', status: 'added' }, 'docs/specs-old/x.md'],
  ])('a pull request with %s is a maintainer\'s to approve; the approver may still send it back', async (_, file, named) => {
    const maint = await signIn('maint');
    const friend = await signIn('friend');
    world.files.push(file);
    const res = await approve(friend);
    expect(res.status).toBe(403);
    expect(res.text).toContain(named);
    expect(world.comments).toEqual([]);
    clock += 60_000;
    expect((await ask(friend, 'PUT', REVIEW, { verdict: 'notes', note: 'Not yet.', edits: [] })).status).toBe(200);
    expect(world.merges).toEqual([]);
    expect((await approve(maint)).status).toBe(200);
    await until('the merge', () => world.merges.length === 1);
  });

  it('with `builds` off the approval lands the spec and starts no run; a maintainer\'s still does', async () => {
    config.approvers.builds = false;
    await signIn('maint');
    const friend = await signIn('friend');
    expect((await approve(friend)).status).toBe(200);
    await until('the merge', () => world.merges.length === 1);
    await until('the skipped trigger', () => query("SELECT * FROM actions WHERE login = 'approver-five'").some((r) => /forbidden/.test(String(r.answer))));
    expect(query('SELECT * FROM runs')).toEqual([]);
    await noted();
  });

  it('a link inside the folders is a maintainer\'s to approve', async () => {
    await signIn('maint');
    const friend = await signIn('friend');
    world.links = ['docs/ui/0040-meals.html'];
    const res = await approve(friend);
    expect(res.status).toBe(403);
    expect(res.text).toContain('docs/ui/0040-meals.html');
    expect(world.comments).toEqual([]);
  });

  it('a file outside the folders that shows up after the approval stops the landing', async () => {
    await signIn('maint');
    const friend = await signIn('friend');
    world.checks = [{ id: 1, name: 'test', status: 'in_progress', conclusion: null }];
    expect((await approve(friend)).status).toBe(200);
    await until('the wait', () => timers.some((t) => !t.done));
    world.files.push({ filename: 'server.js', status: 'added' });
    world.checks = [{ id: 1, name: 'test', status: 'completed', conclusion: 'success' }];
    fire();
    await until('left open', () => world.comments.some((c) => c.body.includes('server.js')));
    expect(world.merges).toEqual([]);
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

  it('nothing else is an approver\'s: no merge, no run, no token, no proxied path', async () => {
    await signIn('maint');
    const friend = await signIn('friend');
    for (const [method, target, body] of [['POST', '/api/forge/pulls/40/merge', { sha: HEAD }], ['POST', '/api/forge/pulls/40/build', {}], ['POST', '/api/agent-runs', { kind: 'code', refs: { issue: 1 } }], ['POST', '/api/forge/pulls/40/landing/cancel', {}],
      ['POST', '/api/review-tokens', { label: 'x' }], ['GET', '/api/review-tokens'], ['GET', '/api/agent-tokens'], ['GET', '/api/runner-tokens'], ['GET', '/api/v1/tasks'], ['POST', '/api/v1/tasks', {}], ['DELETE', REVIEW]]) {
      const res = await ask(friend, method, target, body);
      expect(res.status, `${method} ${target}`).toBe(403);
      expect(res.text).not.toContain('own api');
    }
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
  it('a pull request with no files is no spec', async () => {
    expect(await outsideFiles({ pullFiles: async () => [] }, ['docs/specs'], 1)).toHaveLength(1);
    const one = { pullFiles: async () => [{ path: 'docs/specs/a.md', previousPath: null, status: 'added' }] };
    expect(await outsideFiles({ ...one, folder: async (ref, dir) => (ref === 'abc' && dir === 'docs/specs' ? [{ path: 'docs/specs/a.md', plain: true }] : []) }, ['docs/specs/'], 1, 'abc')).toEqual([]);
    for (const p of ['docs/specs/AGENTS.md', 'docs/specs/x/claude.md', 'docs/specs/.claude/settings.json', 'docs/specs/.hidden']) expect(await outsideFiles({ pullFiles: async () => [{ path: p, previousPath: null }] }, ['docs/specs'], 1, 'abc')).toEqual([p]);
    // Gone from the folder, or a link there now: not a plain file, so not theirs
    expect(await outsideFiles({ ...one, folder: async () => [] }, ['docs/specs'], 1, 'abc')).toEqual(['docs/specs/a.md']);
    expect(await outsideFiles({ ...one, folder: async () => [{ path: 'docs/specs/a.md', plain: false }] }, ['docs/specs'], 1, 'abc')).toEqual(['docs/specs/a.md']);
  });
  it('the one write is a review', () => {
    expect(approverMay('PUT', '/proposals/0001-a/review')).toBe(true);
    for (const [m, p] of [['POST', '/proposals/0001-a/review'], ['PUT', '/proposals/0001-a/review/x'], ['PUT', '/api/x'], ['GET', '/api/runner-tokens/3'], ['OPTIONS', '/']]) expect(approverMay(m, p), `${m} ${p}`).toBe(false);
  });
});
