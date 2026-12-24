/**
 * @module server/forge-actions
 *
 * The things cornfield does to a forge, and nothing else (spec 0001 section 3, CF-08 and PIPE-05; ADR 0006): land a
 * green pull request, re-run a failed check, and the pipeline's own two steps (server/pipeline.js). These are the routes
 * that change anything, so every rule is checked here, on the server, whatever the page showed:
 *
 *   POST /api/forge/pulls/<n>/merge   { sha }          lands the pull request at head `sha` (step 3 of the pipeline)
 *   POST /api/forge/pulls/<n>/rerun   { sha, check }   re-runs one failed check on head `sha`
 *   POST /api/forge/issues/<n>/spec   { digest }       step 1: a branch, a stub proposal and a draft spec pull request for the issue
 *   POST /api/forge/pulls/<n>/build   { slug, sha, digest }   step 2: the build issue of an approved proposal of the spec pull request
 *
 * The two steps first show their plan (`GET` on the same address, server/forge-routes.js) and are asked for with that
 * plan's `digest`: the server plans again and refuses (409) a plan that is not the one confirmed. They are idempotent: a
 * second ask answers 200 with what the first made (`created: false`) instead of making it again.
 *
 * In this order, each step refusing in words:
 *
 *   1. POST only (405 otherwise); a signed-in maintainer only (the guard in front answers 401 and 403; without
 *      sign-in there is nobody to act as, 403)
 *   2. same origin only (`sameOrigin`, as the sign-out and the review PUT; with a public URL, its scheme too): a form
 *      on another site cannot send it. A page on a sibling subdomain is same-site, so the maintainer's cookie rides
 *      along: its refusal (403) is not counted toward their ceiling below, and is written down at most once a minute
 *      per person (server/throttle.js `noteRefusedOrigin`), so it can neither use up their budget nor grow the audit table
 *   3. a ceiling on attempts of any kind per person per minute (`ATTEMPTS_PER_MINUTE`, 429 with Retry-After), before
 *      a row is written: refused attempts must not grow the audit table without end. From here every refusal is a row
 *   4. a JSON body (here up to 4 KB, the rest not read)
 *   5. not twice: one attempt at a time for the same action on the same target, a few seconds before it is asked
 *      again, and a ceiling of actions per person per minute (429 with Retry-After)
 *   6. the permission asked of the forge now, with their own token, never the session's kept copy: someone who has
 *      stopped being a maintainer a minute ago is refused (403)
 *   7. the forge's own state, read now: the pull request is open and not a draft, every check on its head is green,
 *      and `sha` is that head (409 otherwise: a push since they looked means they look again). `forge.merge` is the
 *      only way in, with `onlyIfGreen` and the sha: there is no force and no admin override to ask for. A re-run
 *      only takes a check the forge just listed as failed on that head, where `canRerun`. A pipeline step plans
 *      again from the forge (the issue is open; the review that approves is a maintainer's and was not edited) and
 *      only adds: a branch, a file, a pull request, an issue, never changes or removes one
 *
 * A forge that may still be working out whether the pull request can be merged (`checking`: just after a push, or a move of the
 * base) is asked again, all of step 7 each time, after each of `LAND_WAITS_MS`. Still not told, it is refused (409) in words,
 * and the pull request gets one comment saying so (`sayNotLanded`), once for each head.
 *
 * Every attempt from cornfield's own page under that ceiling, the ones refused and the ones the forge failed, is a row in `actions`
 * (server/db.js), begun before anything is asked of the forge and finished with the answer after (`auth.begin`,
 * `auth.finish`). Without an audit to write to nothing is done.
 *
 * One more write is not about a pull request: **a new idea** (docs/threads.md), `POST /api/forge/threads { title, body }`, which opens an issue
 * with the threads label as the signed-in maintainer (`serveIdea`, below). It goes through the same doors, in the same order:
 * POST, signed in, same origin, the flood ceiling, an audit row begun, JSON (here up to 96 KB), not twice, the permission asked of
 * the forge now. The row keeps the title and the text's length, never the text. It only adds: an issue, and on Forgejo the
 * threads label first when the repo lacks it (the answer, and so the row, says `labelsMade`).
 *
 * A pull request lands by the config's `forge.mergeMethod` (`merge`, `squash`, `rebase`, or Forgejo's `fast-forward-only`; `merge` when unset), the way
 * the repo lands its pull requests; the forge refuses a method the repo does not allow, in its own words.
 */

import { ForgeError, RERUN_STATES, canRerun, isMaintainer, hasAdapter } from './forge.js';
import { sameOrigin } from './proposals.js';
import { planSpec, planBuild, startSpec, openBuildIssue } from './pipeline.js';
import { PROPOSAL_FILE } from './files.js';
import { Refused, throttle, countAttempt, noteRefusedOrigin } from './throttle.js';
import { defuse } from './defuse.js';

// The limits live in server/throttle.js (reviews share them); these are re-exported for the callers that always had them here
export { COOLDOWN_MS, PER_MINUTE, ATTEMPTS_PER_MINUTE, countAttempt } from './throttle.js';
import { proposalPayload, landedPayload } from './hooks.js';
import { ideaInput, createIdea, threadsOff } from './threads.js';
import { postNote } from './reviews.js';

/** How long Land it waits before each time it asks again a forge that is still checking whether the pull request can be merged (10 seconds in all) */
export const LAND_WAITS_MS = Object.freeze([1000, 2000, 3000, 4000]);

/** A request body is a sha and a check's id */
const MAX_BODY = 4096;
/** A new idea's request: a title and a text of up to 20,000 characters, in JSON (any of it may be escaped) */
const IDEA_BODY = 96 * 1024;

const STATUS = { unauthorized: 401, forbidden: 403, 'not-found': 404, conflict: 409, invalid: 400, 'rate-limited': 429, unavailable: 502, 'not-green': 409, 'too-large': 413 };
const SHA = /^[0-9a-f]{7,64}$/i;
const DIGEST = /^[0-9a-f]{32}$/;
/** What each action is called in the words of a refusal, and what it asks of the person */
const DOING = { merge: 'Landing', rerun: 'Re-running', spec: 'Starting a spec', build: 'Opening the build issue', idea: 'Opening an idea' };
const ONLY_MAINTAINERS = { merge: 'land pull requests or re-run checks', rerun: 'land pull requests or re-run checks', spec: 'start specs', build: 'open build issues', idea: 'open ideas' };

/** Reads a small JSON object body, or refuses */
function readJson(req, max = MAX_BODY) {
  return new Promise((resolve, reject) => {
    if (!/^application\/json(?:\s*;|$)/i.test(String(req.headers['content-type'] || ''))) {
      req.resume();
      reject(new Refused(415, 'Send the request as JSON (Content-Type: application/json).', 'invalid'));
      return;
    }
    const chunks = [];
    let size = 0;
    let over = false;
    req.on('data', (c) => {
      if (over) return;
      size += c.length;
      if (size <= max) { chunks.push(c); return; }
      // Too large: answered now, and the rest is not read (the connection closes once the answer is sent)
      over = true;
      req.pause();
      reject(Object.assign(new Refused(413, 'The request is too large for an action.', 'invalid', { Connection: 'close' }), { closeAfter: true }));
    });
    req.on('error', () => reject(new Refused(400, 'The request could not be read.', 'invalid')));
    req.on('end', () => {
      if (over) return;
      try {
        const body = JSON.parse(Buffer.concat(chunks).toString('utf8'));
        if (body === null || typeof body !== 'object' || Array.isArray(body)) throw new Error('not an object');
        resolve(body);
      } catch {
        reject(new Refused(400, 'The request is not a JSON object.', 'invalid'));
      }
    });
  });
}

/**
 * The permission of the signed-in user on the repo, asked of the forge now with their own token. Refuses unless it is
 * the same forge user as the session's and a maintainer.
 */
async function assertMaintainerNow(forge, session, config, action) {
  const me = await forge.me();
  if (String(me.id) !== String(session.userId)) throw new Refused(403, 'The forge says this sign-in is someone else now; sign in again.', 'forbidden');
  const permission = await forge.permission(config.forge.repo, me.login);
  if (!isMaintainer(permission)) throw new Refused(403, `Only the repo's maintainers ${ONLY_MAINTAINERS[action]}; ${me.login} is not one now.`, 'forbidden');
}

/** What an answer from the forge may change: the kept lists and pull requests are old now */
async function forgetKept(auth, config) {
  try {
    (await auth.store()).prepare('DELETE FROM forge_cache WHERE key LIKE ?').run(`${config.forge.type}|%`);
  } catch { /* a cache that cannot be cleared expires in a minute */ }
}

/** How a pull request cornfield lands is merged: the config's `forge.mergeMethod`, `merge` when unset */
export const mergeMethodOf = (config) => config.forge.mergeMethod || 'merge';

/**
 * Lands pull request `n` at head `sha`, the one way cornfield lands anything: `forge.merge` with `onlyIfGreen` and the
 * sha (the forge adapter checks open, not a draft, still at `sha`, every check green and its own readiness), then the
 * `pr.landed` hook, then the kept forge answers are let go. Land it (above) and landing on approval (server/lander.js)
 * both call this, so the two cannot differ. Throws what `forge.merge` throws.
 * @param {{ forge: import('./forge.js').Forge, config: any, where?: { proposals: string }, hooks?: import('./hooks.js').Hooks | null, auth: { store: null | (() => Promise<import('node:sqlite').DatabaseSync>) } }} ctx
 * @param {number} n
 * @param {string} sha
 * @param {string} login who landed it, for the hook
 * @returns {Promise<{ sha: string }>}
 */
export async function landPull({ forge, config, where, hooks, auth }, n, sha, login) {
  const landed = await forge.merge(n, { onlyIfGreen: true, sha, method: mergeMethodOf(config) });
  hooks?.emit('pr.landed', () => landedPayload(forge, where || { proposals: config.proposals }, n, sha, login));
  await forgetKept(auth, config);
  return landed;
}

/** `landPull`, asked again after each of `waits` while the forge may still be checking whether the pull request can be merged */
async function landWhenChecked(ctx, n, sha, login, waits) {
  for (const ms of waits) {
    try {
      return await landPull(ctx, n, sha, login);
    } catch (err) {
      if (!(err instanceof ForgeError) || !err.checking) throw err;
    }
    await new Promise((resolve) => { setTimeout(resolve, ms); });
  }
  return landPull(ctx, n, sha, login);
}

/** Says on pull request `n` why Land it did not land it, once for each head and reason. True when the comment is there; it never fails the answer. */
async function sayNotLanded(forge, n, sha, why) {
  const text = `Not landed at ${sha.slice(0, 7)}: ${why} Nothing was merged; press Land it again in a minute, or look at the pull request for conflicts.`;
  try {
    const said = defuse(text);
    if (!(await forge.comments(n)).some((c) => c.body === said)) await postNote(forge, n, text);
    return true;
  } catch (err) {
    console.error(`[cornfield] why #${n} was not landed could not be said on it: ${err instanceof Error ? err.message : err}`);
    return false;
  }
}

/**
 * The action the request is, or null for any other path.
 * @param {string} reqPath
 * @returns {{ n: number, action: 'merge' | 'rerun' | 'spec' | 'build' } | null}
 */
export function actionOf(reqPath) {
  const m = /^\/api\/forge\/(pulls|issues)\/([1-9]\d{0,8})\/(merge|rerun|build|spec)$/.exec(reqPath);
  // A spec is started on an issue; everything else is done to a pull request
  if (!m || (m[1] === 'issues') !== (m[3] === 'spec')) return null;
  return { n: Number(m[2]), action: /** @type {'merge' | 'rerun' | 'spec' | 'build'} */ (m[3]) };
}

/**
 * Answers an action request. The caller has found `reqPath` to be an action's.
 * @param {import('node:http').IncomingMessage} req
 * @param {import('node:http').ServerResponse} res
 * @param {{ n: number, action: 'merge' | 'rerun' | 'spec' | 'build' }} what
 * @param {{ config: object, where?: { proposals: string }, hooks?: import('./hooks.js').Hooks | null, session: { login: string, userId: string } | null, auth: { store: null | (() => Promise<import('node:sqlite').DatabaseSync>), forgeFor: Function, record: Function }, now?: () => number, landWaitsMs?: readonly number[], publicHost?: string | null, publicOrigin?: string | null }} ctx `landWaitsMs`: the tests' own `LAND_WAITS_MS`
 * @param {(status: number, body: object, headers?: object) => void} send
 */
export async function serveAction(req, res, what, ctx, send) {
  const { config, session, auth, now = Date.now } = ctx;
  const { n, action } = what;
  if (req.method !== 'POST') {
    req.resume();
    return send(405, { ok: false, error: `${DOING[action]} is done with POST.`, code: 'invalid' }, { Allow: action === 'spec' || action === 'build' ? 'GET, HEAD, POST' : 'POST' });
  }
  if (!session || !auth.store) {
    req.resume();
    return send(403, { ok: false, error: `${DOING[action]} is done as the signed-in maintainer: set up sign-in first (docs/sign-in.md).`, code: 'forbidden' });
  }
  const target = `${config.forge.repo}#${n}`;
  // The origin first, before the flood count: a same-site page's POST rides on the maintainer's cookie, and a refused one must not use up
  // their budget. It is written down at most once a minute (`noteRefusedOrigin`), so such a page cannot grow the audit table either
  if (!sameOrigin(req, ctx.publicHost ?? null, [], ctx.publicOrigin ?? null)) {
    req.resume();
    const answer = { ok: false, error: 'Do this from cornfield\'s own page.', code: 'forbidden' };
    await noteRefusedOrigin(ctx, req, session, { action, target, request: { action, number: n }, answer }, now());
    return send(403, answer);
  }
  // Past the ceiling nothing is written down: a flood of refused attempts cannot grow the audit table
  const flood = countAttempt(ctx, session.userId, now());
  if (flood) {
    req.resume();
    return send(flood.status, { ok: false, error: flood.message, code: flood.code }, flood.headers);
  }
  /** @type {Record<string, unknown>} */
  const request = { action, number: n };
  let rowTarget = target;
  let rowId = null;
  let closeAfter = false;
  let release = () => {};
  /** @type {{ status: number, body: object, headers?: object, forgeStatus?: number | null }} */
  let out;
  try {
    // No audit, no action: a row that cannot be begun means the forge is not touched
    try {
      rowId = await auth.begin({ login: session.login, action, target, request });
    } catch (err) {
      console.error(`[cornfield] the audit row of ${action} ${target} could not be written: ${err instanceof Error ? err.message : err}`);
      throw new Refused(503, 'cornfield cannot write its audit log, so it will not act on the forge.', 'unavailable');
    }

    let body;
    try {
      body = await readJson(req);
    } catch (err) {
      closeAfter = Boolean(err && err.closeAfter);
      throw err;
    }
    const sha = typeof body.sha === 'string' && SHA.test(body.sha) ? body.sha.toLowerCase() : null;
    if (action !== 'spec' && !sha) throw new Refused(400, 'Say which commit: the head you were looking at.', 'invalid');
    if (sha) request.sha = sha;
    // The pipeline's steps confirm a plan: the digest of what the person was shown
    const digest = typeof body.digest === 'string' && DIGEST.test(body.digest) ? body.digest : null;
    let slug = null;
    if (action === 'spec' || action === 'build') {
      if (!digest) throw new Refused(400, 'Say which plan: the digest of what you were shown.', 'invalid');
      request.digest = digest;
    }
    if (action === 'build') {
      slug = typeof body.slug === 'string' && body.slug.length <= 200 && PROPOSAL_FILE.test(`${body.slug}.json`) ? body.slug : null;
      if (!slug) throw new Refused(400, 'Say which proposal: its name in the proposals folder.', 'invalid');
      request.slug = slug;
      rowTarget = `${target}/${slug}`;
    }
    let check = null;
    if (action === 'rerun') {
      check = typeof body.check === 'string' && body.check.length > 0 && body.check.length <= 200 && !body.check.includes('\0') ? body.check : null;
      if (!check) throw new Refused(400, 'Say which check to re-run.', 'invalid');
      request.check = check;
      rowTarget = `${target}/${check}`;
    }

    // Per target, not per person: two maintainers asking the same thing at once get one, not two
    release = throttle(ctx, session.userId, `${action}|${n}|${check || slug || ''}`, now());
    const forge = auth.forgeFor(session);
    await assertMaintainerNow(forge, session, config, action);

    if (action === 'spec') {
      // What would be made is worked out again from the forge; it has to be what was shown
      const plan = await planSpec(forge, config, ctx.where || { proposals: config.proposals }, n);
      request.branch = plan.branch;
      request.path = plan.path;
      if (!plan.existing && plan.digest !== digest) throw new ForgeError(`What starting a spec for #${n} would make has changed since it was shown (the issue was edited); look again.`, { code: 'conflict' });
      const done = await startSpec(forge, plan);
      await forgetKept(auth, config);
      out = { status: done.created ? 201 : 200, body: { ok: true, action, created: done.created, number: n, pull: done.pull, branch: plan.branch, path: plan.path } };
    } else if (action === 'build') {
      const plan = await planBuild(forge, ctx.where || { proposals: config.proposals }, n, /** @type {string} */ (slug));
      request.path = plan.path;
      // An issue the first ask made is found whatever has changed since; a new one is made only for the plan that was shown
      if (!plan.existing && plan.sha.toLowerCase() !== sha) throw new ForgeError(`Pull request #${n} has changed since it was looked at (its proposal is now at ${plan.sha.slice(0, 7)}); look again.`, { code: 'conflict' });
      if (!plan.existing && plan.digest !== digest) throw new ForgeError(`What the build issue for ${slug} would say has changed since it was shown (a new review, or a push); look again.`, { code: 'conflict' });
      const done = await openBuildIssue(forge, plan);
      // Only an issue this ask made is news: a second ask that found the first one's says nothing again
      if (done.created) ctx.hooks?.emit('build.opened', async () => ({ ...(await proposalPayload(forge, ctx.where || { proposals: config.proposals }, plan, { actor: session.login })), issue: done.issue.number }));
      await forgetKept(auth, config);
      out = { status: done.created ? 201 : 200, body: { ok: true, action, created: done.created, number: n, slug, issue: done.issue, path: plan.path } };
    } else if (action === 'merge') {
      const method = mergeMethodOf(config);
      request.method = method;
      let landed;
      try {
        landed = await landWhenChecked({ forge, config, where: ctx.where, hooks: ctx.hooks, auth }, n, /** @type {string} */ (sha), session.login, ctx.landWaitsMs ?? LAND_WAITS_MS);
      } catch (err) {
        if (err instanceof ForgeError && err.checking) request.commented = await sayNotLanded(forge, n, /** @type {string} */ (sha), err.message);
        throw err;
      }
      out = { status: 200, body: { ok: true, merged: true, number: n, sha: landed.sha, head: sha, method } };
    } else {
      const pull = await forge.pull(n);
      if (pull.state !== 'open') throw new ForgeError(`Pull request #${n} is ${pull.state}; its checks are not re-run from here.`, { code: 'conflict' });
      if (pull.head.sha.toLowerCase() !== sha) throw new ForgeError(`Pull request #${n} has changed since it was looked at (its head is now ${pull.head.sha.slice(0, 7)}); look again.`, { code: 'conflict' });
      const found = (await forge.checks(pull.head.sha)).find((c) => c.id === check);
      if (!found) throw new ForgeError(`${check} is not a check on the head of pull request #${n}; look again.`, { code: 'conflict' });
      if (!canRerun(found)) {
        throw new ForgeError(RERUN_STATES.includes(found.state) ? `${found.name} cannot be re-run from cornfield; re-run it on the forge.` : `${found.name} has not failed; only a failed or cancelled check is re-run.`, { code: 'conflict' });
      }
      await forge.rerun(found);
      await forgetKept(auth, config);
      out = { status: 202, body: { ok: true, rerun: true, number: n, check: found.id, name: found.name, head: sha } };
    }
  } catch (err) {
    if (err instanceof Refused) out = { status: err.status, body: { ok: false, error: err.message, code: err.code }, headers: err.headers };
    else if (err instanceof ForgeError) {
      const wait = err.rateLimit && err.rateLimit.retryAfter != null ? { 'Retry-After': String(Math.ceil(err.rateLimit.retryAfter)) } : {};
      out = { status: STATUS[err.code] || 502, body: { ok: false, error: err.message, code: err.code }, headers: wait, forgeStatus: err.status ?? (err.code === 'unavailable' ? null : STATUS[err.code] || null) };
    } else {
      out = { status: 500, body: { ok: false, error: 'Something went wrong in cornfield; the log says what.', code: 'unavailable' } };
      console.error(`[cornfield] ${action} ${target}: ${err instanceof Error ? err.stack || err.message : err}`);
    }
  } finally {
    release();
  }
  if (rowId !== null) {
    try {
      await auth.finish(rowId, { target: rowTarget, request, status: 'forgeStatus' in out ? out.forgeStatus ?? null : out.status, answer: out.body });
    } catch (err) {
      console.error(`[cornfield] the audit row of ${action} ${target} could not be finished: ${err instanceof Error ? err.message : err}`);
    }
  }
  if (closeAfter) res.on('finish', () => req.destroy());
  send(out.status, out.body, out.headers);
}

/**
 * POST /api/forge/threads { title, body }: a new idea, an issue with the threads label, opened as the signed-in maintainer. The
 * caller has found the path and the method to be this; every refusal is in words and written down, as in `serveAction`.
 * @param {import('node:http').IncomingMessage} req
 * @param {import('node:http').ServerResponse} res
 * @param {{ config: any, session: { login: string, userId: string } | null, auth: { store: null | (() => Promise<import('node:sqlite').DatabaseSync>), forgeFor: Function, begin: Function, finish: Function, record: Function }, now?: () => number, publicHost?: string | null, publicOrigin?: string | null }} ctx
 * @param {(status: number, body: object, headers?: object) => void} send
 */
export async function serveIdea(req, res, ctx, send) {
  const { config, session, auth, now = Date.now } = ctx;
  if (!config.forge || !hasAdapter(config.forge.type)) {
    req.resume();
    return send(config.forge ? 501 : 404, { ok: false, error: config.forge ? `cornfield has no adapter for the forge type ${JSON.stringify(config.forge.type)} yet.` : 'No forge is configured: set `forge` in cornfield.config.js.', code: config.forge ? 'unavailable' : 'not-found' });
  }
  if (threadsOff(config)) {
    req.resume();
    return send(404, { ok: false, error: 'Threads are off in this config (threads: false).', code: 'not-found' });
  }
  if (!session || !auth.store) {
    req.resume();
    return send(403, { ok: false, error: `${DOING.idea} is done as the signed-in maintainer: set up sign-in first (docs/sign-in.md).`, code: 'forbidden' });
  }
  const target = config.forge.repo;
  // The origin first, before the flood count, and written down at most once a minute: as in `serveAction`
  if (!sameOrigin(req, ctx.publicHost ?? null, [], ctx.publicOrigin ?? null)) {
    req.resume();
    const answer = { ok: false, error: 'Do this from cornfield\'s own page.', code: 'forbidden' };
    await noteRefusedOrigin(ctx, req, session, { action: 'idea', target, request: { action: 'idea' }, answer }, now());
    return send(403, answer);
  }
  const flood = countAttempt(ctx, session.userId, now());
  if (flood) {
    req.resume();
    return send(flood.status, { ok: false, error: flood.message, code: flood.code }, flood.headers);
  }
  /** @type {Record<string, unknown>} */
  const request = { action: 'idea' };
  let rowId = null;
  let closeAfter = false;
  let release = () => {};
  /** @type {{ status: number, body: object, headers?: object, forgeStatus?: number | null }} */
  let out;
  try {
    try {
      rowId = await auth.begin({ login: session.login, action: 'idea', target, request });
    } catch (err) {
      console.error(`[cornfield] the audit row of idea ${target} could not be written: ${err instanceof Error ? err.message : err}`);
      throw new Refused(503, 'cornfield cannot write its audit log, so it will not act on the forge.', 'unavailable');
    }
    let asked;
    try {
      asked = await readJson(req, IDEA_BODY);
    } catch (err) {
      closeAfter = Boolean(err && err.closeAfter);
      throw err;
    }
    let idea;
    try {
      idea = ideaInput(asked);
    } catch (err) {
      throw new Refused(400, err instanceof Error ? err.message : 'That is not an idea.', 'invalid');
    }
    // The audit keeps what was asked for, not the words: the title, and how long the text was
    request.title = idea.title;
    request.bodyLength = idea.body.length;
    release = throttle(ctx, session.userId, `idea|${idea.title.toLowerCase().slice(0, 80)}`, now());
    const forge = auth.forgeFor(session);
    await assertMaintainerNow(forge, session, config, 'idea');
    const issue = await createIdea(forge, config, idea);
    await forgetKept(auth, config);
    // A label the forge did not have yet and that cornfield made for it (Forgejo) is part of the answer, and so of the audit row
    out = { status: 201, body: { ok: true, action: 'idea', created: true, number: issue.number, issue: { number: issue.number, title: issue.title, url: issue.url }, ...(issue.labelsMade ? { labelsMade: issue.labelsMade } : {}) } };
  } catch (err) {
    if (err instanceof Refused) out = { status: err.status, body: { ok: false, error: err.message, code: err.code }, headers: err.headers };
    else if (err instanceof ForgeError) {
      const wait = err.rateLimit && err.rateLimit.retryAfter != null ? { 'Retry-After': String(Math.ceil(err.rateLimit.retryAfter)) } : {};
      out = { status: STATUS[err.code] || 502, body: { ok: false, error: err.message, code: err.code }, headers: wait, forgeStatus: err.status ?? (err.code === 'unavailable' ? null : STATUS[err.code] || null) };
    } else {
      out = { status: 500, body: { ok: false, error: 'Something went wrong in cornfield; the log says what.', code: 'unavailable' } };
      console.error(`[cornfield] idea ${target}: ${err instanceof Error ? err.stack || err.message : err}`);
    }
  } finally {
    release();
  }
  if (rowId !== null) {
    try {
      await auth.finish(rowId, { target, request, status: 'forgeStatus' in out ? out.forgeStatus ?? null : out.status, answer: out.body });
    } catch (err) {
      console.error(`[cornfield] the audit row of idea ${target} could not be finished: ${err instanceof Error ? err.message : err}`);
    }
  }
  if (closeAfter) res.on('finish', () => req.destroy());
  send(out.status, out.body, out.headers);
}
