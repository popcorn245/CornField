/**
 * @module server/approvers
 *
 * Spec approvers (config `proposals.approvers`, docs/config.md): people who may approve and send back specs without maintaining
 * the repo. An approver signs in with the forge like anyone, sees what a maintainer sees of the map and the specs, and their review counts.
 * Everything else stays a maintainer's: landing a pull request by hand, re-running checks, asking for agent runs, tokens, settings.
 *
 * What keeps an approval from ever shipping code: an approver approves only a pull request into the default branch in which every changed file
 * is a document inside `proposals.approvers.paths`. What changed is worked out from two fixed commits, the one that is approved and the one where
 * it left the default branch, never from the forge's list of the pull request. It is checked when they press Approve, whenever the approval
 * is counted, and once more just before the pull request lands (`proposals.approveLands`), which is done with the sign-in of a maintainer.
 *
 * Who an approver is comes from the config the server started with, never from a pull request, a cookie or the page.
 */

import { ForgeError, isMaintainer } from './forge.js';

const lower = (v) => String(v ?? '').toLowerCase();

/** `config.forge` as `createForge` takes it, with who the approvers are and what they may approve, so a review read through that forge can count theirs */
export const forgeOf = (config) => (config.forge ? { ...config.forge, approvers: config.approvers?.logins ?? [], approverRules: { paths: config.approvers?.paths ?? [], builds: config.approvers?.builds === true } } : config.forge);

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

/**
 * What differs between two commits, folder by folder: a folder with the same sha is the same and is not opened, and one that no approver's
 * file can lie in is named, not opened.
 * @param {import('./forge.js').Forge} forge
 * @param {readonly string[]} folders
 * @param {string} from
 * @param {string} to
 * @returns {Promise<{ outside: string[], count: number }>} `outside`: what an approver may not approve; `count`: how many files changed (counted no further than one past the most)
 */
async function changesBetween(forge, folders, from, to) {
  const out = { outside: /** @type {string[]} */ ([]), count: 0 };
  const open = async (prefix, a, b) => {
    const [was, is] = await Promise.all([a, b].map(async (sha) => new Map((sha ? await forge.tree(sha) : []).map((e) => [e.name, e]))));
    for (const name of new Set([...was.keys(), ...is.keys()])) {
      if (out.count > MAX_APPROVER_FILES) return;
      const [x, y] = [was.get(name), is.get(name)];
      if (x && y && x.sha === y.sha && x.mode === y.mode) continue;
      const file = `${prefix}${name}`;
      const [dirX, dirY] = [x?.type === 'tree', y?.type === 'tree'];
      if (dirX || dirY) {
        if (folders.some((dir) => `${dir}/`.startsWith(`${file}/`) || file.startsWith(`${dir}/`))) await open(`${file}/`, dirX ? x.sha : null, dirY ? y.sha : null);
        else { out.count++; out.outside.push(`${file}/`); }
      }
      if ((x && !dirX) || (y && !dirY)) {
        out.count++;
        if (!theirs(file, folders) || (y && !dirY && (y.type !== 'blob' || y.mode !== PLAIN))) out.outside.push(file);
      }
    }
  };
  await open('', from, to);
  return out;
}

/**
 * Why pull request `n` is not a spec approver's to approve at the commit `sha`, as the end of "Pull request #n …", or null when it is:
 * it goes into the default branch and changes only documents inside their folders. What cannot be worked out for certain is a reason too.
 * The caller merges only `sha`, so what is checked here is what lands.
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
  let changed;
  if (pull.mergedAt) {
    // Landed already, so nothing moves any more and the default branch holds it: the forge's own list says what it was
    const files = await forge.pullFiles(n);
    changed = { count: files.length, outside: files.flatMap((f) => [f.path, f.previousPath]).filter((p) => typeof p === 'string' && p !== '' && !theirs(p, folders)) };
  } else {
    let from;
    try {
      from = await forge.mergeBase(main, sha);
      changed = from ? await changesBetween(forge, folders, from, sha) : null;
    } catch (err) {
      if (!(err instanceof ForgeError) || !['not-found', 'too-large'].includes(err.code)) throw err;
    }
    if (!changed) return `cannot be compared with ${main} for certain`;
  }
  if (changed.count > MAX_APPROVER_FILES) return `changes more than ${MAX_APPROVER_FILES} files`;
  if (changed.outside.length) return `also changes ${outsideWords([...new Set(changed.outside)])}`;
  return changed.count ? null : 'changes no files';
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
