/**
 * @vitest-environment node
 *
 * Landing on approval while the forge is still checking whether the pull request can be merged (server/lander.js, #319): Forgejo
 * answers a merge with 405 "Please try again later" just after the base moved. The landing waits for a limited time and lands, or
 * is left open and says why: on the pull request, and to the review page and the node panel (`notLanded`). The forge is Forgejo's
 * own adapter over a fake one on loopback; the clock is wound by hand.
 */
import { describe, it, expect, afterEach } from 'vitest';
import { DatabaseSync } from 'node:sqlite';
// @ts-expect-error plain JS module, no declarations
import { createLander, CHECKING_MS } from '../../server/lander.js';
// @ts-expect-error plain JS module, no declarations
import { migrate } from '../../server/db.js';
// @ts-expect-error plain JS module, no declarations
import { createForge } from '../../server/forge.js';
// @ts-expect-error plain JS module, no declarations
import { proposalHash, reviewComment } from '../../server/reviews.js';
import { fakeForge } from './fake-forge.js';

const SLUG = '0040-meals';
const FILE = `docs/specs/proposals/${SLUG}.json`;
const TEXT = '{ "version": 1 }\n';
const HEAD = 'a'.repeat(40);
const R = '/repos/owner/name';
const at = '2026-11-03T09:00:00Z';

describe('landing on approval while Forgejo is still checking the pull request', () => {
  let fake;
  afterEach(async () => { await fake?.close(); });

  async function rig() {
    const w = { mergeable: true, busy: true, merged: false, merges: 0, posted: [], clock: Date.parse(at), checks: 'success' };
    const review = { id: 1, user: { login: 'maintainer-one' }, body: reviewComment(SLUG, { verdict: 'approved', note: '', edits: [], proposal: proposalHash(TEXT) }, { login: 'maintainer-one' }), html_url: 'u', created_at: at, updated_at: at };
    fake = await fakeForge({
      'GET /user': { body: { id: 7, login: 'maintainer-one' } },
      [`GET ${R}`]: { body: { permissions: { admin: true } } },
      [`GET ${R}/pulls/40`]: () => ({ body: { number: 40, title: 'Meals', state: w.merged ? 'closed' : 'open', merged: w.merged, mergeable: w.mergeable, head: { ref: 'spec/meals', sha: HEAD }, base: { ref: 'main' } } }),
      [`GET ${R}/pulls/40/files?limit=50`]: { body: [{ filename: FILE, status: 'added' }] },
      [`GET ${R}/issues/40/comments?limit=50`]: { body: [review] },
      [`POST ${R}/issues/40/comments`]: (req) => { w.posted.push(JSON.parse(req.body).body); return { status: 201, body: { ...review, id: 2 } }; },
      [`GET ${R}/raw/${FILE}?ref=${HEAD}`]: { body: TEXT },
      [`GET ${R}/commits/${HEAD}/status?limit=50`]: () => ({ body: { statuses: [{ context: 'test', status: w.checks }] } }),
      [`POST ${R}/pulls/40/merge`]: () => {
        w.merges++;
        if (w.busy) return { status: 405, body: { message: 'Please try again later' } };
        w.merged = true;
        return { status: 200 };
      },
    });
    const forge = createForge({ type: 'forgejo', url: 'https://git.example.org', repo: 'owner/name' }, { token: 'tok-not-real', apiUrl: fake.url });
    const db = new DatabaseSync(':memory:');
    migrate(db);
    const timers = [];
    const lander = createLander({
      config: { proposals: 'docs/specs/proposals', forge: { type: 'forgejo', repo: 'owner/name' } },
      auth: { store: async () => db, forgeForUser: async () => forge, record: async () => {} },
      now: () => w.clock,
      timer: { setTimeout: (fn) => { timers.push(fn); return {}; }, clearTimeout: () => {} },
    });
    return {
      w, lander,
      state: () => db.prepare('SELECT state FROM landings').get().state,
      approve: () => lander.start({ pull: 40, slug: SLUG, sha: HEAD, who: { userId: '7', login: 'maintainer-one' } }),
      look: async (ms) => { w.clock += ms; timers.shift()?.(); await lander.idle(); },
    };
  }

  it('"Please try again later" is waited out, and it lands saying nothing', async () => {
    const r = await rig();
    await r.approve();
    expect([r.w.merges, r.state()]).toEqual([1, 'pending']);
    r.w.busy = false;
    await r.look(20_000);
    expect([r.w.merges, r.w.merged, r.state()]).toEqual([2, true, 'landed']);
    expect(r.w.posted).toEqual([]);
    expect(r.lander.notLanded(40)).toBeNull();
  });

  it('still refused after the limit: left open, one comment on the pull request, and the reason kept for the review page at that head', async () => {
    for (const answer of [{ mergeable: true }, { mergeable: false }]) {
      const r = await rig();
      Object.assign(r.w, answer);
      await r.approve();
      await r.look(CHECKING_MS - 1);
      expect(r.state()).toBe('pending');
      expect(r.w.posted).toEqual([]);
      await r.look(1);
      expect(r.state()).toBe('left-open');
      expect(r.w.merged).toBe(false);
      expect(r.w.posted).toHaveLength(1);
      expect(r.w.posted[0]).toContain('Left open: its checks passed, but after 10 minutes it still could not be merged.');
      expect(r.w.posted[0]).toContain('it is still checking it, or it conflicts with its base');
      expect(r.lander.notLanded(40, HEAD)).toMatchObject({ slug: SLUG, by: 'maintainer-one', why: expect.stringContaining('still could not be merged') });
      expect(r.lander.notLanded(40, 'b'.repeat(40))).toBeNull(); // a push: what was said is of another head
      // approved again: it begins again, and the old reason goes
      r.w.busy = false;
      r.w.mergeable = true;
      await r.approve();
      expect(r.state()).toBe('landed');
      expect(r.lander.notLanded(40)).toBeNull();
      await fake.close();
    }
  });

  it('the limit counts only the time its checks were green', async () => {
    const r = await rig();
    await r.approve();
    r.w.checks = 'pending'; // run again
    await r.look(60_000);
    r.w.checks = 'success';
    await r.look(CHECKING_MS);
    expect(r.state()).toBe('pending');
    expect(r.w.posted).toEqual([]);
  });
});
