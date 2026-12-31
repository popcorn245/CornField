/**
 * @module server/approvers
 *
 * Spec approvers (config `proposals.approvers`, docs/config.md): people who may approve and send back specs without maintaining
 * the repo. An approver signs in with the forge like anyone, sees what a maintainer sees of the map and the specs, and their review counts.
 * Everything else stays a maintainer's: landing a pull request by hand, re-running checks, asking for agent runs, tokens, settings.
 *
 * What keeps an approval from ever shipping code: an approver approves only a pull request in which every file, under its old name and
 * its new one, is inside `proposals.approvers.paths`. That is checked when they press Approve, and once more just before the
 * pull request lands (`proposals.approveLands`), which is done with the sign-in of a maintainer who is signed in to cornfield.
 *
 * Who an approver is comes from the config the server started with, never from a pull request, a cookie or the page.
 */

import { isMaintainer } from './forge.js';

const lower = (v) => String(v ?? '').toLowerCase();

/** `config.forge` as `createForge` takes it, with the approvers' logins, so a review read through that forge can count theirs */
export const forgeOf = (config) => (config.forge ? { ...config.forge, approvers: config.approvers?.logins ?? [] } : config.forge);

/**
 * Whether `login` is a spec approver: listed in the config, and let into the repo by the forge now.
 * @param {readonly string[] | undefined | null} logins
 * @param {string} login
 * @param {string} permission what the forge says of them now
 */
export const isApprover = (logins, login, permission) => typeof permission === 'string' && permission !== '' && permission !== 'none' && (logins ?? []).some((l) => lower(l) === lower(login));

/** Whether a review by `login` counts: a maintainer's, or a spec approver's */
export const reviewCounts = (logins, login, permission) => isMaintainer(permission) || isApprover(logins, login, permission);

/** The files agents take instructions from, and anything hidden: a maintainer's wherever they lie, a specs folder included */
const INSTRUCTIONS = /(?:^|\/)(?:(?:agents|claude|gemini)(?:\.local)?\.md$|\.)/i;

/** Whether a file is inside one of the folders */
const inside = (file, folders) => folders.some((dir) => file.startsWith(`${dir.replace(/\/+$/, '')}/`));

/**
 * The files of pull request `n` an approver may not approve: outside `paths`, by the new name or the old, an agent's instructions, or
 * not a plain file at `sha` (a link, a submodule). Empty: every file is a plain one inside. A pull request whose files cannot be listed
 * throws; one that lists none is not a spec, and answers so. The caller merges only `sha`, so what is checked here is what lands.
 * @param {import('./forge.js').Forge} forge
 * @param {readonly string[]} paths
 * @param {number} n
 * @param {string} sha the head that is approved, or merged
 * @returns {Promise<string[]>}
 */
export async function outsideFiles(forge, paths, n, sha) {
  const files = await forge.pullFiles(n);
  if (!files.length) return ['(no files)'];
  const outside = [...new Set(files.flatMap((f) => [f.path, f.previousPath]).filter((p) => typeof p === 'string' && p !== '' && (!inside(p, paths) || INSTRUCTIONS.test(p))))];
  if (outside.length) return outside;
  const there = files.filter((f) => f.status !== 'removed').map((f) => f.path);
  const folders = [...new Set(there.map((p) => p.slice(0, p.lastIndexOf('/'))))];
  const plain = new Set((await Promise.all(folders.map((dir) => forge.folder(sha, dir)))).flat().filter((e) => e.plain).map((e) => e.path));
  return there.filter((p) => !plain.has(p));
}

/** The words for the files that are a maintainer's: the first few, and how many more */
export const outsideWords = (files) => `${files.slice(0, 3).join(', ')}${files.length > 3 ? ` and ${files.length - 3} more` : ''}`;

/**
 * What an approver's session may ask of the server: every read but the token lists, and one write, the review of a proposal. The
 * routes behind check the person again; this is the fence in front of them. The repo's proxied paths are not theirs (server/server.js).
 * @param {string | undefined} method
 * @param {string} reqPath
 */
export function approverMay(method, reqPath) {
  if (/^\/api\/[a-z]+-tokens(?:\/|$)/.test(reqPath)) return false;
  if (method === 'GET' || method === 'HEAD') return true;
  return method === 'PUT' && /^\/proposals\/[^/]+\/review$/.test(reqPath);
}
