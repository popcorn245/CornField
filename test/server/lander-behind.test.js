/**
 * @vitest-environment node
 *
 * Landing on approval when the approved PR fell behind its base (server/lander.js, `forge.mergeMethod:
 * 'fast-forward-only'`): it is rebased first and lands only once the new head's checks are green, so what lands is what the checks ran on. The forge is
 * an object in memory (test/server/forge-forgejo.test.js holds Forgejo's own `catchUp`), the clock is wound by hand.
 */
import { describe, it, expect } from 'vitest';
import { DatabaseSync } from 'node:sqlite';
// @ts-expect-error plain JS module, no declarations
import { createLander } from '../../server/lander.js';
// @ts-expect-error plain JS module, no declarations
import { migrate } from '../../server/db.js';
// @ts-expect-error plain JS module, no declarations
import { ForgeError } from '../../server/forge.js';
// @ts-expect-error plain JS module, no declarations
import { proposalHash } from '../../server/reviews.js';

const SLUG = '0040-meals';
const FILE = `docs/specs/proposals/${SLUG}.json`;
const TEXT = '{ "version": 1 }\n';
const A = 'a'.repeat(40);
const B = 'b'.repeat(40);
const C = 'c'.repeat(40);
const conflict = (why) => new ForgeError(why, { code: 'conflict' });

async function rig({ method = 'fast-forward-only', other = [], catchUps = [], merges = [], checks = {}, texts = {} } = {}) {
  const db = new DatabaseSync(':memory:');
  migrate(db);
  const w = { head: A, state: 'open', merged: [], posted: [], audit: [], asked: [] };
  const at = '2026-11-03T09:00:00Z';
  const review = { id: '1', author: { login: 'maintainer-one' }, body: `\`\`\`cornfield-review ${SLUG}\n${JSON.stringify({ verdict: 'approved', note: '', edits: [], proposal: proposalHash(TEXT) })}\n\`\`\``, url: 'u', createdAt: at, updatedAt: at };
  const forge = {
    repo: 'owner/name', forge: 'forgejo',
    me: async () => ({ id: '7', login: 'maintainer-one' }),
    permission: async () => 'admin',
    pull: async () => ({ number: 40, title: 'Meals', state: w.state, draft: false, author: null, head: { ref: 'spec/meals', sha: w.head }, base: { ref: 'main' }, url: 'u', createdAt: at, updatedAt: at }),
    pullFiles: async () => [{ path: FILE, status: 'added' }],
    comments: async () => [review],
    comment: async (_n, body) => { w.posted.push(body); return { ...review, id: '2', body }; },
    file: async (sha) => texts[sha] ?? TEXT,
    checks: async (sha) => { w.asked.push(sha); return [{ id: '1', name: 'test', state: checks[sha] ?? 'success' }]; },
    catchUp: async (_n, sha) => { const step = catchUps.shift(); w.asked.push(`catchUp ${sha[0]}`); if (step instanceof Error) throw step; if (step) w.head = step; return !!step; },
    sameChange: async (_n, _from, to) => !other.includes(to),
    merge: async (_n, opts) => { const step = merges.shift(); w.merged.push(opts.sha); if (step instanceof Error) throw step; w.state = 'merged'; return { sha: opts.sha }; },
  };
  const timers = [];
  const lander = createLander({
    config: { proposals: 'docs/specs/proposals', forge: { type: 'forgejo', repo: 'owner/name', mergeMethod: method } },
    auth: { store: async () => db, forgeForUser: async () => forge, record: async (r) => { w.audit.push(r); } },
    now: () => Date.parse(at),
    timer: { setTimeout: (fn) => { timers.push(fn); return {}; }, clearTimeout: () => {} },
  });
  return {
    w, checks, lander, forge,
    row: () => ({ ...db.prepare('SELECT sha, state FROM landings').get() }),
    approve: () => lander.start({ pull: 40, slug: SLUG, sha: A, who: { userId: '7', login: 'maintainer-one' } }),
    look: async () => { timers.shift()?.(); await lander.idle(); },
  };
}

describe('landing an approved PR that fell behind its base', () => {
  it('rebases it, waits for the new head\'s checks, and lands that head', async () => {
    const r = await rig({ catchUps: [B, null], checks: { [B]: 'pending' } });
    await r.approve();
    expect(r.w.merged).toEqual([]);
    await r.look();
    expect(r.row()).toEqual({ sha: B, state: 'pending' });
    expect(r.lander.pending(40)).toMatchObject({ sha: B, by: 'maintainer-one' });
    expect(r.w.merged).toEqual([]); // its checks still run
    r.checks[B] = 'success';
    await r.look();
    expect(r.w.merged).toEqual([B]);
    expect(r.row()).toEqual({ sha: B, state: 'landed' });
    expect(r.w.posted).toEqual([]);
    expect(r.w.audit.map((a) => a.answer?.why).filter(Boolean)).toEqual(['waiting for the checks', 'rebased onto its base, waiting for the checks']);
  });

  it('the base moves between the look and the merge: rebased again, not left open', async () => {
    const r = await rig({ catchUps: [null, B, null], merges: [conflict('behind')] });
    await r.approve();
    expect(r.row()).toEqual({ sha: A, state: 'pending' });
    await r.look();
    expect(r.w.merged).toEqual([A, B]);
    expect(r.row()).toEqual({ sha: B, state: 'landed' });
  });

  it('a rebase that conflicts leaves it open, in words, once', async () => {
    const r = await rig({ catchUps: [conflict('Pull request #40 is behind its base and does not rebase onto it cleanly.')] });
    await r.approve();
    expect(r.w.merged).toEqual([]);
    expect(r.row().state).toBe('left-open');
    expect(r.w.posted).toHaveLength(1);
    expect(r.w.posted[0]).toContain('does not rebase onto it cleanly');
  });

  it('a red check after the rebase leaves it open', async () => {
    const r = await rig({ catchUps: [B], checks: { [B]: 'failure' } });
    await r.approve();
    await r.look();
    expect(r.w.merged).toEqual([]);
    expect(r.row().state).toBe('left-open');
  });

  it('the proposal is not the approved one at the new head: it does not land', async () => {
    const r = await rig({ catchUps: [B, null], texts: { [B]: '{ "version": 1, "title": "Other" }\n' } });
    await r.approve();
    await r.look();
    expect(r.w.merged).toEqual([]);
  });

  it('a push after the rebase still cancels it', async () => {
    const r = await rig({ catchUps: [B], other: [C] });
    await r.approve();
    r.w.head = C;
    await r.look();
    expect(r.w.merged).toEqual([]);
    expect(r.row().state).toBe('cancelled');
    expect(r.w.posted[0]).toContain('a push after approval');
  });

  it('a head that moved while the merge was refused is judged at the next look, not cancelled at once', async () => {
    const r = await rig({ catchUps: [null, conflict('was pushed to'), null], merges: [conflict('the head moved')] });
    await r.approve();
    expect(r.row().state).toBe('left-open'); // the head did not move: a refusal for good
    const m = await rig({ catchUps: [null, null], checks: { [B]: 'pending' } });
    const merge = m.forge.merge;
    m.forge.merge = async () => { m.w.head = B; m.forge.merge = merge; throw conflict('the head moved'); };
    await m.approve();
    expect(m.row()).toEqual({ sha: A, state: 'pending' });
    await m.look();
    expect(m.row()).toEqual({ sha: B, state: 'pending' });
    expect(m.w.posted).toEqual([]);
  });

  it('cancelled while the forge compares the heads: nothing lands', async () => {
    const r = await rig({ catchUps: [B] });
    await r.approve();
    r.forge.sameChange = async () => { await r.lander.cancel(40, { forge: r.forge, login: 'maintainer-one' }); return true; };
    await r.look();
    expect(r.w.merged).toEqual([]);
    expect(r.row()).toEqual({ sha: A, state: 'cancelled' });
  });

  it('any other merge method rebases nothing, and a moved head cancels', async () => {
    const moved = await rig({ method: 'rebase', checks: { [A]: 'pending' } });
    await moved.approve();
    moved.w.head = B;
    await moved.look();
    expect(moved.row().state).toBe('cancelled');
    const r = await rig({ method: 'rebase', catchUps: [B] });
    await r.approve();
    expect(r.w.asked).not.toContain('catchUp a');
    expect(r.w.merged).toEqual([A]);
  });
});
