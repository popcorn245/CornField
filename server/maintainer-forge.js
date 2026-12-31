/**
 * @module server/maintainer-forge
 *
 * The forge as a maintainer who is signed in to cornfield now, for what cornfield does with nobody at the page (the spec poll, the
 * triggers) and for what a spec approver's own token cannot do (server/approvers.js): ask who may do what, and land the spec they approved.
 */

import { isMaintainer } from './forge.js';

/** The most signed-in users tried before giving up for this time */
export const MAX_CANDIDATES = 5;

const iso = (ms) => new Date(ms).toISOString();

/**
 * The forge as the newest live sign-in of a user who is a maintainer now, and their login, or null when there is none: the sign-ins of
 * maintainers (as last asked) are tried newest first, at most `MAX_CANDIDATES` users, and a token the forge refuses passes to the next. The token is only asked who it is and
 * what it may do on the repo. Shared with the triggers (server/triggers.js), which confirm a commenter with it.
 * @param {{ auth: { store: () => Promise<import('node:sqlite').DatabaseSync>, forgeForUser: (userId: string) => Promise<import('./forge.js').Forge> }, repo: string, now?: () => number }} opts
 * @returns {Promise<{ forge: import('./forge.js').Forge, login: string } | null>}
 */
export async function findMaintainerForge({ auth, repo, now = Date.now }) {
  const rows = /** @type {{ user_id: string, permission: string }[]} */ ((await auth.store()).prepare("SELECT user_id, permission FROM sessions WHERE token <> '' AND expires_at > ? ORDER BY created_at DESC, rowid DESC").all(iso(now())));
  const users = [...new Set(rows.filter((r) => isMaintainer(r.permission)).map((r) => r.user_id))].slice(0, MAX_CANDIDATES);
  for (const userId of users) {
    try {
      const forge = await auth.forgeForUser(userId);
      const me = await forge.me();
      if (String(me.id) === userId && isMaintainer(await forge.permission(repo, me.login))) return { forge, login: me.login };
    } catch { /* this user's token is gone or refused: the next one */ }
  }
  return null;
}
