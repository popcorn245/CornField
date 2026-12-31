/**
 * @module server/approvers
 *
 * Spec approvers (config `proposals.approvers`, docs/config.md): people who may approve and send back specs without maintaining
 * the repo. An approver signs in with the forge like anyone, sees what a maintainer sees of the map and the specs, and their review counts.
 * Everything else stays a maintainer's: landing a pull request by hand, re-running checks, asking for agent runs, tokens, settings.
 *
 * What keeps an approval from ever shipping code: an approver approves only a pull request into the default branch in which every changed file
 * is a document inside `proposals.approvers.paths`. What changed is read from the commits it brings,
 * each against its parent, never from the forge's list of the pull request. It is checked when they press Approve, whenever the approval
 * is counted, and once more just before the pull request lands (`proposals.approveLands`), which is done with the sign-in of a maintainer.
 *
 * Who an approver is comes from the config the server started with, never from a pull request, a cookie or the page.
 */

import { ForgeError, isMaintainer } from './forge.js';

const lower = (v) => String(v ?? '').toLowerCase();

/** `config.forge` as `createForge` takes it, with who the approvers are and what they may approve, so a review read through that forge can count theirs */
export const forgeOf = (config) => (config.forge ? { ...config.forge, approvers: config.approvers?.logins ?? [], approverRules: { paths: config.approvers?.paths ?? [], builds: config.approvers?.builds === true, mergeMethod: config.forge.mergeMethod } } : config.forge);

/** @typedef {string | { login: string, id: string | number }} Listed an approver as the config lists them: by login, or by login and the forge's id for the account */

/**
 * Whether `login` is a spec approver: listed in the config, and let into the repo by the forge now. One listed with an id is that account
 * only: a login someone else has taken since, or an id that is not known, is nobody.
 * @param {readonly Listed[] | undefined | null} listed
 * @param {string} login
 * @param {string} permission what the forge says of them now
 * @param {string | number | null} [id] the forge's id for the account
 */
export const isApprover = (listed, login, permission, id = null) => typeof permission === 'string' && permission !== '' && permission !== 'none'
  && (listed ?? []).some((l) => (typeof l === 'string' ? lower(l) === lower(login) : lower(l.login) === lower(login) && id !== null && String(l.id) === String(id)));

/** The files agents take instructions from, and anything hidden: a maintainer's wherever they lie, a specs folder included */
const INSTRUCTIONS = /(?:^|\/)(?:(?:agents|claude|gemini)(?:\.local)?\.md$|\.)/i;

/** What an approver's pull request may hold: documents and pictures, nothing that runs outside a page */
export const APPROVER_FILES = Object.freeze(['.md', '.json', '.html', '.png', '.jpg', '.jpeg', '.webp', '.gif', '.svg']);
/** The most files a pull request an approver approves may change */
export const MAX_APPROVER_FILES = 200;
/** The mode git keeps for a plain file: not a link, not a submodule, not a program */
const PLAIN = '100644';

const trimmed = (paths) => paths.map((dir) => dir.replace(/\/+$/, ''));
/** Whether a file is a document inside one of the folders, and no agent's instructions */
const theirs = (file, folders) => folders.some((dir) => file.startsWith(`${dir}/`)) && !INSTRUCTIONS.test(file) && APPROVER_FILES.some((ext) => file.toLowerCase().endsWith(ext));

/** The most commits such a pull request may bring, and the most folders cornfield opens to look at them */
export const MAX_APPROVER_COMMITS = 50;
export const MAX_APPROVER_TREES = 400;

const cannot = (why) => new ForgeError(why, { code: 'invalid' });

/** Reads folders by sha, each once, up to the most; every name in one is there once and is a plain name */
function treeReader(forge) {
  const read = new Map();
  return (sha) => {
    if (!sha) return Promise.resolve(new Map());
    if (!read.has(sha)) {
      if (read.size >= MAX_APPROVER_TREES) throw cannot('There are too many folders to look at.');
      read.set(sha, forge.tree(sha).then((entries) => {
        const byName = new Map(entries.map((e) => [e.name, e]));
        if (byName.size !== entries.length || entries.some((e) => e.name === '' || e.name.includes('/'))) throw cannot('A folder names something twice, or not plainly.');
        return byName;
      }));
    }
    return read.get(sha);
  };
}

/**
 * What differs between two commits, folder by folder, added to `out`: a folder with the same sha is the same and is not opened, and one that no approver's
 * file can lie in is named, not opened.
 * @param {(sha: string | null) => Promise<Map<string, { type: string, mode: string, sha: string }>>} tree
 * @param {readonly string[]} folders
 * @param {string} from
 * @param {string} to
 * @param {{ outside: Set<string>, touched: Set<string> }} out `outside`: what an approver may not approve; `touched`: every file that changed (no further than a little past the most)
 */
async function changesBetween(tree, folders, from, to, out) {
  const open = async (prefix, a, b) => {
    const [was, is] = [await tree(a), await tree(b)];
    for (const name of new Set([...was.keys(), ...is.keys()])) {
      if (out.touched.size > MAX_APPROVER_FILES) return;
      const [x, y] = [was.get(name), is.get(name)];
      if (x && y && x.sha === y.sha && x.mode === y.mode && x.type === y.type) continue;
      const file = `${prefix}${name}`;
      const [dirX, dirY] = [x?.type === 'tree', y?.type === 'tree'];
      if (dirX || dirY) {
        if (folders.some((dir) => `${dir}/`.startsWith(`${file}/`) || file.startsWith(`${dir}/`))) await open(`${file}/`, dirX ? x.sha : null, dirY ? y.sha : null);
        else out.outside.add(`${file}/`);
      }
      if ((x && !dirX) || (y && !dirY)) {
        out.touched.add(file);
        if (!theirs(file, folders) || (y && !dirY && (y.type !== 'blob' || y.mode !== PLAIN))) out.outside.add(file);
      }
    }
  };
  await open('', from, to);
}

/** The first of `files` that was there at `from` (itself, or a folder it lies in) and is not at `tip`, or null */
async function goneSince(tree, files, from, tip) {
  if (from === tip) return null;
  for (const file of files) {
    let [a, b] = [/** @type {string | null} */ (from), /** @type {string | null} */ (tip)];
    for (const name of file.split('/')) {
      const [x, y] = [(await tree(a)).get(name), (await tree(b)).get(name)];
      if (!x) break;
      if (!y || y.type !== x.type) return file;
      if (x.type !== 'tree') break;
      [a, b] = [x.sha, y.sha];
    }
  }
  return null;
}

/**
 * Why pull request `n` is not a spec approver's to approve at the commit `sha`, as the end of "Pull request #n …", or null when it is:
 * it goes into the default branch, and each commit it brings changes only documents inside their folders. What cannot be worked out for certain is
 * a reason too. The caller merges only `sha`, so what is checked here is what lands, whichever way the repo merges.
 * @param {import('./forge.js').Forge} forge
 * @param {number} n
 * @param {string} sha the head that is approved, or merged
 * @param {import('./forge.js').Pull} [read] the pull request, when the caller has just read it
 * @returns {Promise<string | null>}
 */
export async function approverProblem(forge, n, sha, read) {
  const folders = trimmed(forge.approverRules?.paths ?? []);
  const [pull, main] = await Promise.all([read ?? forge.pull(n), forge.defaultBranch()]);
  if (pull.base.ref !== main) return `goes into ${pull.base.ref}, not ${main}`;
  const out = { outside: /** @type {Set<string>} */ (new Set()), touched: /** @type {Set<string>} */ (new Set()) };
  if (pull.mergedAt) {
    // Landed already, so nothing moves any more and the default branch holds it: the forge's own list says what it was
    for (const f of await forge.pullFiles(n, { whole: true })) for (const p of [f.path, f.previousPath]) if (typeof p === 'string' && p !== '') { out.touched.add(p); if (!theirs(p, folders)) out.outside.add(p); }
    return verdictOf(out);
  }
  const unsure = `cannot be compared with ${main} for certain`;
  try {
    const ahead = await forge.ahead(main, sha);
    if (!ahead?.tip || !ahead.commits || typeof ahead.total !== 'number') return unsure;
    if (ahead.total > MAX_APPROVER_COMMITS) return `brings more than ${MAX_APPROVER_COMMITS} commits`;
    if (ahead.commits.length !== ahead.total) return unsure;
    if (ahead.commits.some((c) => c.parents.length > 1)) return `holds a merge commit (rebase it onto ${main} instead)`;
    // One line of commits, from the head down to one the default branch has
    const parentOf = new Map(ahead.commits.map((c) => [c.sha, c.parents[0]]));
    const line = [];
    let at = sha;
    while (parentOf.has(at) && line.length < ahead.total) { line.push(at); at = /** @type {string} */ (parentOf.get(at)); }
    if (!at || parentOf.has(at) || line.length !== ahead.total) return unsure;
    if (at !== ahead.tip) {
      // A rebase makes the commits anew on the default branch as it is now, so only a line that starts there lands as it was checked
      if (forge.approverRules?.mergeMethod === 'rebase') return `is behind ${main} (rebase it first)`;
      // The line starts at a commit the default branch has
      const start = await forge.ahead(main, at);
      if (start?.total !== 0) return unsure;
    }
    const tree = treeReader(forge);
    for (const commit of line.reverse()) {
      await changesBetween(tree, folders, /** @type {string} */ (parentOf.get(commit)), commit, out);
      if (out.outside.size || out.touched.size > MAX_APPROVER_FILES) return verdictOf(out);
    }
    const gone = await goneSince(tree, out.touched, at, ahead.tip);
    if (gone) return `changes ${gone}, which ${main} has moved or removed since`;
  } catch (err) {
    if (!(err instanceof ForgeError) || !['not-found', 'too-large', 'invalid'].includes(err.code)) throw err;
    return unsure;
  }
  return verdictOf(out);
}

function verdictOf({ outside, touched }) {
  if (touched.size > MAX_APPROVER_FILES) return `changes more than ${MAX_APPROVER_FILES} files`;
  if (outside.size) return `also changes ${outsideWords([...outside])}`;
  return touched.size ? null : 'changes no files';
}

/** The words for the files that are a maintainer's: the first few, and how many more */
export const outsideWords = (files) => `${files.slice(0, 3).join(', ')}${files.length > 3 ? ` and ${files.length - 3} more` : ''}`;

/** What an approver's session may read: the page and its files, the map and its history, the proposals, and the issues, threads and pull requests of the repo (which their own account reads on the forge too) */
const APPROVER_READS = [
  /^\/(?:index\.html)?$/, /^\/manifest\.webmanifest$/, /^\/cornfield\/config\.json$/, /^\/(?:explorer|core|plugins|repo)\/./, /^\/topology\.json$/, /^\/api\/history$/,
  /^\/proposals$/, /^\/proposals\/[^/]+\.json$/, /^\/proposals\/[^/]+\/(?:review|decision|mockups(?:\/\d{1,4})?)$/,
  /^\/api\/forge\/(?:pulls|issues|threads)(?:\/[1-9]\d{0,8})?$/, /^\/api\/forge\/pulls\/[1-9]\d{0,8}\/landing$/,
];

/**
 * What an approver's session may ask of the server: the reads above, and one write, the review of a proposal. Everything else is refused, a
 * route added later too. The routes behind check the person again; this is the fence in front of them. The repo's proxied paths
 * are not theirs (server/server.js), nor are the drafts in its worktrees (server/proposals.js).
 * @param {string | undefined} method
 * @param {string} reqPath
 */
export function approverMay(method, reqPath) {
  if (method === 'GET' || method === 'HEAD') return APPROVER_READS.some((r) => r.test(reqPath));
  return method === 'PUT' && /^\/proposals\/[^/]+\/review$/.test(reqPath);
}
