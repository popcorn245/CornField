/**
 * @module server/forge-forgejo
 *
 * The Forgejo adapter (its v1 API, which Gitea shares) behind the forge interface (server/forge.js): an instance at
 * `<url>/api/v1`, which `forge.url` has to name (there is no default host). It turns Forgejo's answers into the
 * interface's plain data.
 *
 *   - **Sign-in.** `Authorization: token <t>`, which takes a personal token and an OAuth access token alike.
 *   - **Permission.** Forgejo has three levels, so a repo's people are `admin`, `write` or `read` and never
 *     `maintain` or `triage`; its admins are cornfield's. The signed-in user's own comes from the repo itself
 *     (`permissions`); anyone else's from the collaborator endpoint, which only a repo admin may ask (else 403).
 *   - **Issues.** `type=issues` leaves the pull requests out. A new issue's labels are given as ids (Forgejo's API takes no names),
 *     so each is looked up and made when the repo lacks it.
 *   - **Checks.** Forgejo Actions reports each job as a commit status, so the commit's statuses are all the checks
 *     there are. Its API cannot re-run one: none is `rerunnable`.
 *   - **Runs.** `actions/runs` (Forgejo 11 and later, Gitea 1.24 and later), where Actions is on for the repo; an older
 *     instance, or a repo without Actions, answers 404, which is said in words (HTTP 501 from cornfield's routes).
 *     Forgejo gives a run no name of its own, so `name` is the workflow file's.
 *   - **Merge.** `POST …/pulls/<n>/merge` with `head_commit_id`, so a push after the checks makes Forgejo refuse
 *     (409). Before it, `readiness`: Forgejo says the pull request is `mergeable` (no conflicts). Its API does not say
 *     which checks branch protection requires, nor list a workflow that has not reported a status yet, so a commit
 *     whose slow job has not started can look green: branch protection's required checks are the backstop there. It answers nothing, so the merge commit is read back from the pull request.
 *   - **Catching up.** `compare/<head>...<base>` says how far a pull request is behind, `POST …/pulls/<n>/update?style=rebase`
 *     rebases it. Two heads are the same change when their commits' own diffs (`git/commits/<sha>.diff`) are equal: the pull
 *     request's diff is not read, since Forgejo refreshes that one a moment after the head moves.
 *   - **Files.** `raw/<path>?ref=`; a folder or a missing file is null.
 *   - **Tags and releases.** `tags` and `tags/<name>` (the commit carries the time); a release is created with `draft: true`,
 *     which Forgejo keeps as a draft until it is published on the instance.
 *   - **Limits.** Forgejo sends no rate-limit headers; only a `Retry-After` from the instance or a proxy in front of
 *     it is read. A listing is paged 50 at a time (the most it gives by default) and follows `Link`.
 */

import { createClient, ForgeError, FILE_MAX_BYTES, MAX_PAGES } from './forge-http.js';

const NAME = 'Forgejo';
const PER_PAGE = 50;
/** The most tags read */
const MAX_TAGS = 300;
const NO_URL = 'forge.url is required for Forgejo: the instance\'s address, like "https://forgejo.example.org".';

/** Where a forge's API is: `<url>/api/v1`, under a path too when the instance is served from one */
export function forgejoApiUrl(url) {
  let u;
  try { u = new URL(String(url)); } catch { throw new Error(NO_URL); }
  if (u.protocol !== 'https:' && u.protocol !== 'http:') throw new Error(NO_URL);
  return `${u.origin}${u.pathname.replace(/\/+$/, '')}/api/v1`;
}

const enc = encodeURIComponent;
/** A path or a ref with its slashes kept and every segment escaped */
const segments = (p) => p.split('/').map(enc).join('/');
const repoPath = (repo) => segments(repo);

/** Forgejo's Actions system user: what a workflow does on the forge is done as it (id -2, a Bot in Gitea's model since before the fork) */
export const ACTIONS_USER_ID = -2;

// `bot` is set only when the forge says the account is a bot, as GitHub's adapter does: the user's `type` is "Bot" (Gitea's API
// renders the user type, capitalised as GitHub's; an instance that does not send it simply marks nothing), or the user
// is the Actions system user. The agent rule (explorer/agents-model.js) reads it.
const author = (u) => {
  const login = u && (u.login || u.username);
  if (typeof login !== 'string' || !login) return null;
  return { login, url: u.html_url || null, ...(u.type === 'Bot' || u.id === ACTIONS_USER_ID ? { bot: true } : {}) };
};
const labelNames = (labels) => (labels || []).map((l) => (typeof l === 'string' ? l : l.name)).filter((l) => typeof l === 'string');

/** @returns {import('./forge.js').Issue} */
const toIssue = (i) => ({
  number: i.number, title: i.title, state: i.state === 'closed' ? 'closed' : 'open', author: author(i.user), labels: labelNames(i.labels), body: typeof i.body === 'string' ? i.body : '',
  comments: i.comments ?? 0, url: i.html_url, createdAt: i.created_at, updatedAt: i.updated_at, closedAt: i.closed_at ?? null,
});

/** Forgejo marks a draft by a title prefix (WIP: or [WIP] by default); newer versions also say so with `draft` */
const isDraft = (p) => p.draft === true || /^\s*(\[WIP\]|WIP:|Draft:)/i.test(p.title || '');

/** @returns {import('./forge.js').Pull} */
const toPull = (p) => ({
  number: p.number, title: p.title, body: p.body ?? '', state: p.merged || p.merged_at ? 'merged' : p.state === 'closed' ? 'closed' : 'open', draft: isDraft(p),
  author: author(p.user), labels: labelNames(p.labels), head: { ref: p.head?.ref ?? '', sha: p.head?.sha ?? '' }, base: { ref: p.base?.ref ?? '' },
  url: p.html_url, createdAt: p.created_at, updatedAt: p.updated_at, mergedAt: p.merged_at ?? null, mergeSha: p.merged_at || p.merged ? p.merge_commit_sha ?? null : null, closedAt: p.closed_at ?? null,
});

const FILE_STATUS = { added: 'added', copied: 'added', deleted: 'removed', removed: 'removed', renamed: 'renamed', modified: 'modified', changed: 'modified', unchanged: 'modified' };
const toEntry = (e) => ({ name: String(e.path), type: String(e.type), mode: String(e.mode), sha: String(e.sha) });
/** @returns {import('./forge.js').PullFile} */
const toFile = (f) => ({ path: f.filename, status: FILE_STATUS[f.status] || 'modified', previousPath: f.previous_filename || null, additions: f.additions ?? 0, deletions: f.deletions ?? 0 });

/** @returns {import('./forge.js').Comment} */
/** @returns {import('./forge.js').PullCommit} */
const toCommit = (c) => ({ sha: String(c.sha ?? ''), message: typeof c.commit?.message === 'string' ? c.commit.message : '', date: c.commit?.committer?.date ?? c.commit?.author?.date ?? null });

const toComment = (c) => ({ id: String(c.id), author: author(c.user), authorId: c.user?.id == null ? null : String(c.user.id), body: c.body ?? '', url: c.html_url, createdAt: c.created_at, updatedAt: c.updated_at });

// A warning does not count as passing, so it stands in the way like a failure
const STATUS_STATE = { success: 'success', skipped: 'skipped', failure: 'failure', error: 'failure', warning: 'failure', pending: 'running' };
/** @returns {import('./forge.js').Check} */
const toStatus = (s) => ({ id: `status:${s.context}`, name: s.context, state: STATUS_STATE[s.status ?? s.state] || 'queued', url: s.target_url || null, rerunnable: false });

/** The workflow file's name from a run's `path` ("deploy.yaml@refs/heads/main") */
export const workflowFile = (p) => String(p || '').replace(/@.*$/, '').split('/').pop() || '';

const RUN_STATE = { success: 'success', failure: 'failure', cancelled: 'cancelled', canceled: 'cancelled', skipped: 'skipped', neutral: 'neutral', running: 'running', in_progress: 'running' };
/** A run's state: a finished run says how in `conclusion`; one still going has only its `status` (waiting, blocked, running) */
const runState = (r) => RUN_STATE[r.conclusion] || (r.status === 'completed' ? 'failure' : RUN_STATE[r.status]) || 'queued';

/** @returns {import('./forge.js').Run} */
const toRunItem = (r) => ({
  id: String(r.id), workflow: workflowFile(r.path), name: workflowFile(r.path), title: r.display_title ?? '', event: r.event ?? '', branch: r.head_branch ?? '',
  sha: r.head_sha ?? '', state: runState(r), actor: author(r.actor || r.trigger_actor), url: r.html_url ?? null,
  createdAt: r.started_at ?? r.created_at ?? '', updatedAt: r.completed_at ?? r.updated_at ?? r.started_at ?? r.created_at ?? '',
});

/** @returns {import('./forge.js').Permission} */
function fromPermissions(p) {
  if (!p) return 'none';
  if (p.admin) return 'admin';
  if (p.push) return 'write';
  if (p.pull) return 'read';
  return 'none';
}
/** What the collaborator endpoint calls a level (`owner` is the repo's owner, an admin of it) */
const LEVELS = { owner: 'admin', admin: 'admin', write: 'write', read: 'read' };

/**
 * What a commit's diff changes, without what a rebase moves: the line numbers, and the blob ids of text files. All else counts
 * (context lines, modes, renames, line endings, a binary file's new id), so two that are equal are the same change.
 * @param {string} diff
 */
export function changeOfDiff(diff) {
  return diff.split(/^(?=diff --git )/m).map((part) => {
    const binary = /^(Binary files |GIT binary patch)/m.test(part);
    return part.split('\n').map((l) => {
      if (l.startsWith('@@ ')) return '@@';
      const index = /^index \w+\.\.(\w+)(.*)$/.exec(l);
      return index ? `index ${binary ? index[1] : ''}${index[2]}` : l;
    }).join('\n');
  }).join('');
}

/**
 * The Forgejo adapter for one repo and one user's token.
 * @param {{ url?: string, repo: string }} forge the config's `forge`
 * @param {{ token?: string | null, fetch?: typeof fetch, apiUrl?: string, timeoutMs?: number }} [opts]
 * @returns {import('./forge.js').Adapter}
 */
export function createForgejoForge(forge, { token = null, fetch, apiUrl, timeoutMs } = {}) {
  const client = createClient({
    forge: NAME,
    apiUrl: apiUrl || forgejoApiUrl(forge.url),
    token,
    authScheme: 'token',
    headers: { Accept: 'application/json' },
    fetch,
    timeoutMs,
  });
  const repo = repoPath(forge.repo);
  const pullWhat = (n) => `pull request #${n} in ${forge.repo}`;
  /** @type {Promise<import('./forge.js').User> | null} */
  let meOnce = null;

  const me = () => {
    meOnce ??= client.request('GET', 'user', { what: 'the signed-in user' }).then(({ body: u }) => ({
      id: String(u.id), login: u.login, name: u.full_name || null, url: u.html_url ?? null, avatarUrl: u.avatar_url ?? null,
    }));
    meOnce.catch(() => { meOnce = null; });
    return meOnce;
  };

  /**
   * The id of the repo's label called `name`, making the label (plain grey) when it is not there: `{ id, made }`. Only
   * `createIssue` calls this, so a label is only ever made on a write the maintainer asked for, never on a read.
   */
  async function labelId(name) {
    const have = (await client.list(`repos/${repo}/labels?limit=${PER_PAGE}`, { what: `the labels of ${forge.repo}` })).find((l) => typeof l.name === 'string' && l.name.toLowerCase() === name.toLowerCase());
    if (have) return { id: have.id, made: false };
    const { body } = await client.request('POST', `repos/${repo}/labels`, { body: { name, color: '#ededed' }, what: `the label ${name} in ${forge.repo}` });
    return { id: body.id, made: true };
  }

  /** What each commit on `head` and not on `base` changes, in order; null when it cannot be told (a merge or empty commit, a commit gone) */
  async function changeOf(base, head) {
    const { status, body } = await client.request('GET', `repos/${repo}/compare/${enc(base)}...${enc(head)}`, { what: `${base}...${head.slice(0, 7)}`, allow: [404] });
    if (status === 404 || !Array.isArray(body?.commits) || !body.commits.length || body.commits.length !== body.total_commits) return null;
    // A rebase drops a merge commit with whatever was settled in it
    if (body.commits.some((c) => !Array.isArray(c.parents) || c.parents.length !== 1)) return null;
    const out = [];
    for (const c of body.commits) {
      const { body: diff } = await client.request('GET', `repos/${repo}/git/commits/${enc(c.sha)}.diff`, { what: `commit ${String(c.sha).slice(0, 7)}`, raw: true });
      const change = changeOfDiff(String(diff ?? ''));
      if (!change) return null;
      out.push(change);
    }
    return out;
  }
  const baseOf = async (n) => (await client.request('GET', `repos/${repo}/pulls/${n}`, { what: pullWhat(n) })).body.base.ref;

  return {
    me,

    async permission(other, login) {
      const r = repoPath(other);
      const self = token ? await me() : null;
      if (self && self.login.toLowerCase() === login.toLowerCase()) {
        const { status, body } = await client.request('GET', `repos/${r}`, { what: other, allow: [404] });
        return status === 404 ? 'none' : fromPermissions(body.permissions);
      }
      const { status, body } = await client.request('GET', `repos/${r}/collaborators/${enc(login)}/permission`, { what: `${login}'s permission on ${other}`, allow: [404] });
      if (status === 404) return 'none';
      return LEVELS[body.permission] || 'none';
    },

    async issues({ state, labels, limit, since }) {
      const q = new URLSearchParams({ state, type: 'issues', limit: String(PER_PAGE) });
      if (labels.length) q.set('labels', labels.join(','));
      if (since) q.set('since', since);
      const all = await client.list(`repos/${repo}/issues?${q}`, { what: `the issues of ${forge.repo}`, limit, items: (b) => (Array.isArray(b) ? b.filter((i) => !i.pull_request) : b) });
      return all.map(toIssue);
    },

    async searchIssues(words) {
      // The issues' keyword search (`q`, the instance's indexer): one page; the caller still checks each body
      const q = new URLSearchParams({ state: 'all', type: 'issues', q: words, limit: String(PER_PAGE) });
      const { body } = await client.request('GET', `repos/${repo}/issues?${q}`, { what: `the issues of ${forge.repo} that say ${words}` });
      return (Array.isArray(body) ? body : []).filter((i) => !i.pull_request).map(toIssue);
    },

    async pulls({ state, limit, sort }) {
      // Without `sort` the forge's own order, newest first; `recentupdate` is the most recently updated first
      const q = new URLSearchParams({ state, ...(sort === 'updated' ? { sort: 'recentupdate' } : {}), limit: String(PER_PAGE) });
      return (await client.list(`repos/${repo}/pulls?${q}`, { what: `the pull requests of ${forge.repo}`, limit })).map(toPull);
    },

    async changed({ since, limit }) {
      // Without `type` the issues listing holds both kinds; it has no sort, so every page is read and sorted here, oldest update first
      const q = new URLSearchParams({ state: 'open', since, limit: String(PER_PAGE) });
      const all = (await client.list(`repos/${repo}/issues?${q}`, { what: `the open issues and pull requests of ${forge.repo} updated since ${since}` }))
        .map((i) => ({ number: i.number, pull: Boolean(i.pull_request), labels: labelNames(i.labels), updatedAt: i.updated_at }));
      return all.sort((x, y) => Date.parse(x.updatedAt) - Date.parse(y.updatedAt) || x.number - y.number).slice(0, limit);
    },

    async pull(n) {
      return toPull((await client.request('GET', `repos/${repo}/pulls/${n}`, { what: pullWhat(n) })).body);
    },

    async issue(n) {
      const { body } = await client.request('GET', `repos/${repo}/issues/${n}`, { what: `issue #${n} in ${forge.repo}` });
      if (body.pull_request) throw new ForgeError(`#${n} in ${forge.repo} is a pull request, not an issue.`, { code: 'not-found', forge: NAME });
      return toIssue(body);
    },

    async createBranch(name, { from }) {
      let made;
      try {
        made = (await client.request('POST', `repos/${repo}/branches`, { body: { new_branch_name: name, old_branch_name: from }, what: `the branch ${name}` })).body;
      } catch (err) {
        if (err instanceof ForgeError && err.status === 409) throw new ForgeError(`The branch ${name} is there already.`, { code: 'conflict', status: 409, forge: NAME });
        throw err;
      }
      return { name, sha: made?.commit?.id ?? made?.commit?.sha ?? '' };
    },

    async createFile({ branch, path, content, message }) {
      // A POST adds a file; Forgejo refuses (422) one that is there already (replacing is a PUT with its sha, which is not asked)
      const { body } = await client.request('POST', `repos/${repo}/contents/${segments(path)}`, { body: { message, content: Buffer.from(content, 'utf8').toString('base64'), branch }, what: `${path} on ${branch}` });
      return { sha: body?.commit?.sha ?? '' };
    },

    async createPull({ title, body, head, base, draft }) {
      // Forgejo has no draft flag in this call: its marker is the title prefix it reads back (`isDraft`)
      return toPull((await client.request('POST', `repos/${repo}/pulls`, { body: { title: draft ? `WIP: ${title}` : title, body, head, base }, what: `a pull request in ${forge.repo}` })).body);
    },

    async createIssue({ title, body, labels = [] }) {
      // Forgejo takes label ids, not names: each is looked up, and made when the repo lacks it; the issue says which were made
      const ids = [];
      const made = [];
      for (const name of labels) {
        const label = await labelId(name);
        ids.push(label.id);
        if (label.made) made.push(name);
      }
      const issue = toIssue((await client.request('POST', `repos/${repo}/issues`, { body: { title, body, ...(ids.length ? { labels: ids } : {}) }, what: `an issue in ${forge.repo}` })).body);
      return made.length ? { ...issue, labelsMade: made } : issue;
    },

    async pullFiles(n) {
      return (await client.list(`repos/${repo}/pulls/${n}/files?limit=${PER_PAGE}`, { what: `the files of ${pullWhat(n)}`, whole: true })).map(toFile);
    },

    async compare(base, head) {
      const { body } = await client.request('GET', `repos/${repo}/compare/${segments(base)}...${segments(head)}`, { what: `the files of ${head} against ${base} in ${forge.repo}` });
      // Forgejo's comparison lists commits; only a version that also lists files can say which nodes a branch touches
      if (!Array.isArray(body?.files)) throw new ForgeError('This Forgejo does not list the files of a comparison.', { code: 'invalid', forge: NAME });
      return body.files.map(toFile);
    },

    async pullCommits(n) {
      return (await client.list(`repos/${repo}/pulls/${n}/commits?limit=${PER_PAGE}`, { what: `the commits of ${pullWhat(n)}` })).map(toCommit);
    },

    async comments(n, { since } = {}) {
      return (await client.list(`repos/${repo}/issues/${n}/comments?limit=${PER_PAGE}${since ? `&since=${enc(since)}` : ''}`, { what: `the comments on #${n} in ${forge.repo}`, whole: true })).map(toComment);
    },

    async comment(n, body) {
      return toComment((await client.request('POST', `repos/${repo}/issues/${n}/comments`, { body: { body }, what: `#${n} in ${forge.repo}` })).body);
    },

    async editComment(id, body) {
      return toComment((await client.request('PATCH', `repos/${repo}/issues/comments/${id}`, { body: { body }, what: `comment ${id} in ${forge.repo}` })).body);
    },

    async checks(ref) {
      const statuses = await client.list(`repos/${repo}/commits/${segments(ref)}/status?limit=${PER_PAGE}`, { what: `the checks on ${ref} in ${forge.repo}`, items: (b) => b?.statuses });
      return statuses.map(toStatus);
    },

    async rerun(check) {
      throw new ForgeError(`${check.name || check.id} cannot be re-run from cornfield; re-run it on Forgejo.`, { code: 'invalid', forge: NAME });
    },

    async runs({ limit }) {
      let all;
      try {
        all = await client.list(`repos/${repo}/actions/runs?limit=${PER_PAGE}`, { what: `the workflow runs of ${forge.repo}`, limit, items: (b) => b?.workflow_runs });
      } catch (err) {
        if (err instanceof ForgeError && err.code === 'not-found') {
          throw new ForgeError(`Forgejo cannot list the Actions runs of ${forge.repo}: Actions is off for the repo, or the instance is older than Forgejo 11 (or Gitea 1.24), which cannot list runs. Deploys are not read from it.`, { code: 'unavailable', status: 501, forge: NAME, rateLimit: err.rateLimit });
        }
        throw err;
      }
      return all.map(toRunItem);
    },

    async readiness(n) {
      const { body: p } = await client.request('GET', `repos/${repo}/pulls/${n}`, { what: pullWhat(n) });
      if (p.mergeable === false) return { ready: false, why: 'Forgejo says it cannot be merged (conflicts with its base, or branch protection)' };
      return { ready: true };
    },

    async catchUp(n, sha) {
      const refused = (why) => new ForgeError(`Pull request #${n} is behind its base and ${why}.`, { code: 'conflict', forge: NAME });
      const base = await baseOf(n);
      const { body: c } = await client.request('GET', `repos/${repo}/compare/${enc(sha)}...${enc(base)}`, { what: `how far #${n} is behind ${base}` });
      if (typeof c?.total_commits !== 'number') throw new ForgeError(`Forgejo did not say how far #${n} is behind ${base}.`, { code: 'unavailable', forge: NAME });
      if (c.total_commits === 0) return false;
      if (!(await changeOf(base, sha))) throw refused('has a commit that cannot be compared across a rebase (a merge commit or an empty one)');
      try {
        await client.request('POST', `repos/${repo}/pulls/${n}/update?style=rebase`, { what: pullWhat(n) });
      } catch (err) {
        if (err instanceof ForgeError && err.code === 'conflict') throw refused('does not rebase onto it cleanly');
        throw err;
      }
      return true;
    },

    async sameChange(n, from, to) {
      const base = await baseOf(n);
      const before = await changeOf(base, from);
      if (!before) return false;
      const after = await changeOf(base, to);
      return !!after && after.length === before.length && after.every((c, i) => c === before[i]);
    },

    async mergeAt(n, { sha, method }) {
      await client.request('POST', `repos/${repo}/pulls/${n}/merge`, { body: { Do: method, head_commit_id: sha }, what: pullWhat(n) });
      // Forgejo answers an empty 200, so the commit it made is read from the pull request (the head it landed, if it
      // says none). It has landed by now: a read that fails afterwards must not report the merge as failed.
      try {
        const { body } = await client.request('GET', `repos/${repo}/pulls/${n}`, { what: pullWhat(n) });
        return { sha: body?.merge_commit_sha || sha };
      } catch {
        return { sha };
      }
    },

    async branches() {
      return (await client.list(`repos/${repo}/branches?limit=${PER_PAGE}`, { what: `the branches of ${forge.repo}` }))
        .map((b) => ({ name: b.name, sha: b.commit?.id ?? b.commit?.sha ?? '', protected: Boolean(b.protected) }));
    },

    async file(ref, path) {
      const { status, body } = await client.request('GET', `repos/${repo}/raw/${segments(path)}?ref=${enc(ref)}`, { what: `${path} at ${ref}`, raw: true, allow: [404] });
      return status === 404 ? null : /** @type {string} */ (body);
    },

    async defaultBranch() {
      const { body } = await client.request('GET', `repos/${repo}`, { what: forge.repo });
      if (typeof body?.default_branch !== 'string' || body.default_branch === '') throw new ForgeError(`Forgejo did not say which branch is ${forge.repo}'s default.`, { code: 'unavailable', forge: NAME });
      return body.default_branch;
    },

    async tags() {
      return (await client.list(`repos/${repo}/tags?limit=${PER_PAGE}`, { what: `the tags of ${forge.repo}`, limit: MAX_TAGS }))
        .map((t) => ({ name: t.name, sha: t.commit?.sha ?? t.id ?? '' }));
    },

    async tag(name) {
      const { body } = await client.request('GET', `repos/${repo}/tags/${segments(name)}`, { what: `the tag ${name} in ${forge.repo}` });
      const date = body.commit?.created ?? body.commit?.committer?.date;
      if (typeof date !== 'string') throw new ForgeError(`Forgejo did not say when ${name} was made.`, { code: 'unavailable', forge: NAME });
      return { name, sha: body.commit?.sha ?? body.id ?? '', date };
    },

    async createReleaseDraft({ tag, name, body }) {
      // draft: true always. A draft makes no tag until someone publishes it on Forgejo
      const { body: made } = await client.request('POST', `repos/${repo}/releases`, { body: { tag_name: tag, name, body, draft: true, prerelease: false }, what: `a release draft in ${forge.repo}` });
      return { id: String(made.id), url: made.html_url, draft: made.draft === true };
    },

    /** Forgejo names no merge base for two commits, so it is worked out: the parents, outside them, of the commits that `sha` has and `base` lacks */
    async mergeBase(base, sha) {
      const lacks = async (from, to) => {
        const { status, body } = await client.request('GET', `repos/${repo}/compare/${enc(from)}...${enc(to)}`, { what: `where ${to.slice(0, 7)} left ${from}`, allow: [404] });
        const commits = body?.commits ?? [];
        return status === 404 || typeof body?.total_commits !== 'number' || !Array.isArray(commits) ? null : { total: body.total_commits, commits };
      };
      const own = await lacks(base, sha);
      if (!own || own.commits.length !== own.total) return null;
      if (own.total === 0) return sha;
      if (own.commits.some((c) => typeof c.sha !== 'string' || !Array.isArray(c.parents))) return null;
      const mine = new Set(own.commits.map((c) => c.sha));
      const left = [...new Set(own.commits.flatMap((c) => c.parents.map((p) => p.sha)))].filter((p) => !mine.has(p));
      if (left.length > 5) return null;
      // More than one (the base was merged in): the one that holds all the others
      for (const at of left) {
        let holds = true;
        for (const other of left) if (other !== at && (await lacks(at, other))?.total !== 0) { holds = false; break; }
        if (holds) return at;
      }
      return null;
    },

    async tree(sha) {
      const out = [];
      for (let page = 1; page <= MAX_PAGES; page++) {
        const { body } = await client.request('GET', `repos/${repo}/git/trees/${enc(sha)}?page=${page}&per_page=1000`, { what: `the files at ${sha.slice(0, 7)}` });
        if (!Array.isArray(body?.tree) || typeof body.truncated !== 'boolean') break;
        out.push(...body.tree.map(toEntry));
        if (!body.truncated) return out;
        if (!body.tree.length) break;
      }
      throw new ForgeError(`Forgejo did not list every file at ${sha.slice(0, 7)}.`, { code: 'too-large', forge: NAME });
    },

    async fileBytes(ref, path, { maxBytes = FILE_MAX_BYTES } = {}) {
      const { status, body } = await client.request('GET', `repos/${repo}/raw/${segments(path)}?ref=${enc(ref)}`, { what: `${path} at ${ref}`, bytes: true, maxBytes, allow: [404] });
      return status === 404 || !Buffer.isBuffer(body) ? null : body;
    },

    rateLimit: () => client.rateLimit(),
  };
}
