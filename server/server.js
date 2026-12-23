/**
 * @module server/server
 *
 * cornfield's HTTP server: zero dependencies, Node's own `http`. It serves the explorer, the target
 * repo's map and proposals, and, with sign-in, posts a maintainer's review as a comment on a spec PR. What it answers:
 *
 *   GET  /healthz                       { ok: true } and nothing else: the image's health check, open without a session
 *   *    /auth/…                        sign-in (server/auth.js), when it is configured
 *   GET  /                              the explorer (explorer/index.html), with the config's import map
 *   GET  /explorer/…, /core/…, /plugins/<name>/browser.js
 *                                       cornfield's own browser modules (an allowlist, never a folder of the repo)
 *   GET  /topology.json                 the repo's map (cornfield sync writes it)
 *   GET  /topology.cloud.json           the repo's cloud registry, without its env var names
 *   GET  /topology-fixture.json?nodes=… a synthetic map to measure the explorer on, made in memory
 *   GET  /cornfield/config.json         what the browser needs of the config: title, links, forge, sources
 *   GET  /cornfield/house.json          the repo's house file, when `sources.house` is the built-in house source;
 *                                       Home Assistant's floors, areas and devices, when it is `home-assistant`
 *   GET  /repo/<path>.js                a browser module the config names (and the files in its folder)
 *   GET  /cornfield/theme.css, /cornfield/theme/<name>.css
 *                                       the stylesheets the config's `theme` names (css, names): those files only, as text/css
 *   GET  /cornfield/theme/assets/<path> an image or font beside the theme files (png, svg, webp, gif, avif, woff2, woff; 1 MB each)
 *   GET  /cornfield/components/<file>   the built web components (components/dist, listed by its manifest.json), open without a session; a plain 404
 *                                       that says how to build them when this checkout has none (server/components.js)
 *   GET  /cornfield/brand/<key>.<ext>   a brand image the config's `brand` names (logo, wordmark, favicon; svg or png, 512 KB each): those files only
 *   GET  /manifest.webmanifest          the web app manifest: the repo's title, or built from `brand` when the config sets one
 *   GET  /api/history                   the map's git history (core/history.js; spec 0014), when the config says `history: true`: a 404 otherwise
 *   GET  /api/forge/…                   issues pull requests, their files and checks, release notes: read from the forge (server/forge-routes.js)
 *   POST /api/forge/pulls/<n>/merge|rerun   land a green pull request, re-run a failed check (server/forge-actions.js)
 *   POST /api/forge/issues/<n>/spec, /pulls/<n>/build   the pipeline's steps (server/pipeline.js, server/forge-actions.js)
 *   POST /api/forge/release-drafts      the release notes kept as a DRAFT release on the forge (never published, no tag made)
 *   POST /api/reviews                   Approve or Send back with a review token (`Authorization: Bearer cf_rt_…`), no cookie: the one
 *                                       route that answers before the sign-in guard, and takes the token alone (server/review-api.js)
 *   *    /api/review-tokens…, /api/agent-tokens…
 *                                       make, list and revoke review tokens, and agent tokens: the signed-in maintainer only (server/review-api.js)
 *   POST /api/agent-requests            ask for an agent run with an agent token (`Authorization: Bearer cf_at_…`), no cookie: before the guard too (server/agent-api.js)
 *   GET  /api/agent-requests, POST /api/agent-requests/<run>/claim, GET and POST /api/runs/<run>
 *                                       a runner's: list the queue, claim, read and report, with a runner token (`cf_nt_…`) and no cookie, before the guard
 *                                       too; a runner token on any other route is 403 (server/runner-api.js)
 *   *    /api/agent-runs…               the dashboard's runs: list, one, start, stop; the signed-in maintainer only (server/agent-api.js, server/agent-runs.js)
 *   *    /proposals…                    server/proposals.js (with sign-in, the open spec PRs too: server/proposal-pulls.js,
 *                                       and a review is a comment on one: server/reviews.js)
 *   *    <proxy path>/…                 server/proxy.js, for each path the config's `proxy` names
 *
 * Before any route, `Host` must be a loopback name, or with sign-in the public URL's host too (else 421): a page on
 * another site could otherwise reach this server by DNS rebinding (server/bind.js `hostAllowed`).
 * With sign-in configured, every route but /healthz and /auth/… passes the admins-only guard first (server/auth.js):
 * no session is the sign-in page or a 401, a non-maintainer the "ask a maintainer" page or a 403. Without it, `listen`
 * only binds to loopback (server/bind.js); with it and an https public URL, it may bind to any address.
 *
 * No CORS headers, unless the config's `embed.origins` lists a sibling app's origin: then that exact origin may read the routes
 * server/embed.js names, and make two writes, as the signed-in maintainer (docs/embedding.md). The explorer and its sources are
 * all same-origin, so no other site's page has any business reading what cornfield serves.
 */

import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { createHash, randomBytes } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { browserSources, BUILTIN_SOURCES, parseDuration, specPollMs, triggersOf, DEFAULTS, hookWants, ideaLabel, runnerQuietAfterMs } from '../core/config.js';
import { CLOUD_FILE } from '../core/cloud.js';
import { BRAND_SVG_CSP, MANIFEST_PATH, appNameOf, brandAssetFile, brandImages, clientBrand, manifestOf } from '../core/brand.js';
import { clientStrings } from '../core/strings.js';
import { clientLayers } from '../core/layers.js';
import { MAX_THEME_ASSET_BYTES, MAX_THEME_BYTES, THEME_ASSET_PREFIX, THEME_NAME, THEME_SVG_CSP, clientTheme, cssProblems, cssUrls, fontOrigins, themeAssetFile, themeAssetPath, themeUrlTarget } from '../core/theme.js';
import { decodePath, inside, isUnder, named, notFound, readPlain, sendFile, versionOf } from './files.js';
import { serveProposals } from './proposals.js';
import { serveForge } from './forge-routes.js';
import { hasAdapter } from './forge.js';
import { createRuns } from './agent-runs.js';
import { REQUESTS_PATH, serveAgentCall, serveRunRoutes } from './agent-api.js';
import { presentedScope, runnerRoute, serveRunnerCall, serveStrayRunner, takesTokens } from './runner-api.js';
import { REVIEWS_PATH, serveReviewCall, serveTokenRoutes } from './review-api.js';
import { proxyTo } from './proxy.js';
import { HA_ENV, homeAssistantHouse } from '../plugins/house/home-assistant.js';
import { assertBind, hostAllowed } from './bind.js';
import { createAuth, signInSettings } from './auth.js';
import { createHooks, hooksSettings } from './hooks.js';
import { createLander } from './lander.js';
import { createEmbed } from './embed.js';
import { COMPONENTS_PREFIX, createComponents } from './components.js';
import { createSpecPoll } from './spec-poll.js';
import { createRunnerWatch, runnerPresence } from './runner-presence.js';
import { createTriggers } from './triggers.js';
import { brandHead, escapeHtml, moduleHead, themeHead, themeHtmlTag } from './page-head.js';
import { compressResponse } from './compress.js';
import { createHistory } from '../core/history.js';
import { clientWords, readGlossary } from '../core/glossary.js';
import { repoReader } from '../core/repo.js';

/** The glossary's words for the page (core/glossary.js), read through the repo's reader; null without a repo root or a glossary, or when it cannot be read */
function projectWords(config) {
  if (!config.root) return null;
  try { return clientWords(readGlossary(repoReader(config.root), config.words?.glossary)); } catch { return null; }
}

export const CORNFIELD_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const EXPLORER_DIR = path.join(CORNFIELD_DIR, 'explorer');
/** The pure core modules the explorer imports (no Node built-ins, no files): the only ones of core/ served */
export const BROWSER_CORE = ['schema.js', 'proposal.js', 'personas.js', 'cloud.js', 'text.js', 'mentions.js', 'color.js', 'strings.js', 'layers.js', 'release-notes.js', 'words.js', 'ai-words.js'];
/** The explorer files the sign-in pages load: cornfield's tokens, their own stylesheet and the script that applies Light or Dark. Served without a session. */
const SIGN_IN_FILES = new Set(['/explorer/tokens.css', '/explorer/sign-in.css', '/explorer/theme-boot.js']);
/** cornfield's own browser sources, by request path */
const BROWSER_PLUGINS = new Set(Object.values(BUILTIN_SOURCES));
const CORE_DIR = path.join(CORNFIELD_DIR, 'core');
const PLUGINS_DIR = path.join(CORNFIELD_DIR, 'plugins');
const PKG = JSON.parse(fs.readFileSync(path.join(CORNFIELD_DIR, 'package.json'), 'utf8'));

const JSON_HEADERS = { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-cache', 'X-Content-Type-Options': 'nosniff' };
const sendJson = (res, status, body) => { res.writeHead(status, JSON_HEADERS); res.end(JSON.stringify(body)); };

/** The import map the page carries: cornfield's own modules at the version they are now (server/page-head.js), and the config's (repo-local modules a source needs) */
const importMapOf = (config, modules) => JSON.stringify({ imports: { ...modules, ...(config.importMap || {}) } }).replace(/</g, '\\u003c');

/** The real file behind one of cornfield's own browser URLs, or null when it is not one: the explorer's .js and .css, the core modules it imports, and the plugins' sources */
function ownFile(url) {
  if (url.startsWith('/explorer/')) return /\.(?:js|css)$/.test(url) ? inside(EXPLORER_DIR, url.slice('/explorer'.length)) : null;
  if (url.startsWith('/core/')) return BROWSER_CORE.includes(url.slice('/core/'.length)) ? inside(CORE_DIR, url.slice('/core/'.length)) : null;
  return BROWSER_PLUGINS.has(url) ? inside(PLUGINS_DIR, url.slice('/plugins/'.length)) : null;
}
/** One of those URLs with the version of the file behind it, which the browser then keeps (server/files.js `sendFile`) */
const versioned = (url) => { const v = versionOf(ownFile(url)); return v ? `${url}?v=${v}` : url; };

/**
 * The Content-Security-Policy of every page: everything from this origin, nothing from anywhere else
 * (the explorer runs offline from any CDN). An import map is inline, so it is allowed by its hash.
 */
function cspOf(importMap, theme) {
  const { style, font } = fontOrigins(theme);
  const hash = importMap ? ` 'sha256-${createHash('sha256').update(importMap).digest('base64')}'` : '';
  return [
    "default-src 'self'", `script-src 'self'${hash}`, `style-src 'self' 'unsafe-inline'${style.map((o) => ` ${o}`).join('')}`, "img-src 'self' data: blob:",
    "connect-src 'self'", `font-src 'self'${font.map((o) => ` ${o}`).join('')}`, "object-src 'none'", "base-uri 'none'", "frame-ancestors 'none'", "form-action 'self'",
  ].join('; ');
}

/** The theme files the config names, by the path they are served at: `Map<'/cornfield/theme.css' | '/cornfield/theme/<name>.css', rel>` */
function themeFilesOf(config) {
  const t = config.theme || {};
  const out = new Map();
  if (t.css) out.set('/cornfield/theme.css', t.css);
  for (const [n, rel] of Object.entries(t.names || {})) if (THEME_NAME.test(n)) out.set(`/cornfield/theme/${n}.css`, rel);
  return out;
}

/**
 * The assets the theme files themselves name in a `url()` (core/theme.js `themeUrlTarget`), as paths under THEME_ASSET_PREFIX: the only
 * ones a visitor with no session is served. The theme's folder may hold other images (screenshots, drafts) that are not the look; those
 * stay behind the sign-in. Read when asked, so an edited theme counts at once; a file that cannot be read names nothing.
 * @param {object} config
 * @param {Map<string, string>} themeFile themeFilesOf(config)
 * @returns {Set<string>}
 */
function themeAssetsNamed(config, themeFile) {
  const out = new Set();
  for (const [servedAt, rel] of themeFile) {
    try {
      const file = inside(config.root, rel);
      const got = file && readPlain(file, MAX_THEME_BYTES);
      if (!got) continue;
      for (const ref of cssUrls(got.body.toString('utf8'))) {
        const target = themeUrlTarget(ref, servedAt);
        if (target.asset) out.add(target.asset);
      }
    } catch { /* not there: it names nothing */ }
  }
  return out;
}

/**
 * Serves one theme file: text/css and nosniff, only a file the config names, only a plain file whose real path is still inside the repo
 * (server/files.js `inside`: a link out is refused), only up to MAX_THEME_BYTES, and only if it passes the same CSS checks as `cornfield validate`.
 */
function sendTheme(req, res, config, rel, reqPath) {
  try {
    const real = inside(config.root, rel);
    const got = real && readPlain(real, MAX_THEME_BYTES);
    if (!got) return notFound(res, reqPath);
    const text = got.body.toString('utf8');
    if (cssProblems(text, { fonts: config.theme.fonts }).length) return notFound(res, reqPath);
    res.writeHead(200, { 'Content-Type': 'text/css; charset=utf-8', 'Cache-Control': 'no-cache', 'X-Content-Type-Options': 'nosniff' });
    return res.end(req.method === 'HEAD' ? undefined : text);
  } catch {
    return notFound(res, reqPath);
  }
}

/**
 * Serves one image or font from beside the theme (docs/config.md#theme): only a THEME_ASSET_TYPES file under the theme folder
 * (core/theme.js `themeAssetPath`, `themeAssetFile`: plain names, no dot segments, no link out, at most 1 MB), never a listing,
 * with nosniff; an SVG gets a policy of its own, so opened by itself it runs and loads nothing.
 */
function sendThemeAsset(req, res, config, reqPath) {
  try {
    const rel = themeAssetPath(reqPath.slice(THEME_ASSET_PREFIX.length));
    const found = rel && themeAssetFile(config.root, config.theme || {}, rel);
    if (!found || 'problem' in found) return notFound(res, reqPath);
    const body = fs.readFileSync(found.file);
    if (body.length > MAX_THEME_ASSET_BYTES) return notFound(res, reqPath); // it grew since it was looked at
    res.writeHead(200, {
      'Content-Type': found.type, 'Content-Length': body.length, 'Cache-Control': 'no-cache', 'X-Content-Type-Options': 'nosniff',
      ...(found.type === 'image/svg+xml' ? { 'Content-Security-Policy': THEME_SVG_CSP } : {}),
    });
    return res.end(req.method === 'HEAD' ? undefined : body);
  } catch {
    return notFound(res, reqPath);
  }
}

/** The brand images the config names, by the path they are served at: `Map<'/cornfield/brand/<key>.<ext>', rel>` */
function brandFilesOf(config) {
  return new Map(brandImages(config.brand).map((i) => [i.url, i.rel]));
}

/** The page's title: the repo's, then the app's name (cornfield, unless the brand names the app) */
function titleOf(config) {
  const app = appNameOf(config.brand);
  return app && app === config.title ? app : `${config.title} · ${app || 'cornfield'}`;
}

/**
 * Serves one brand image: only a file the config names (`brand.logo`, `wordmark`, `favicon`), a plain svg or png file whose real path
 * is inside the repo, whose bytes match its extension, at most 512 KB (core/brand.js `brandAssetFile`, the check `cornfield validate`
 * makes). nosniff always; an SVG gets a policy of its own and is never inlined into the page.
 */
function sendBrand(req, res, config, rel, reqPath) {
  try {
    const found = brandAssetFile(config.root, rel);
    if ('problem' in found) return notFound(res, reqPath);
    res.writeHead(200, {
      'Content-Type': found.type, 'Content-Length': found.body.length, 'Cache-Control': 'no-cache', 'X-Content-Type-Options': 'nosniff',
      ...(found.type === 'image/svg+xml' ? { 'Content-Security-Policy': BRAND_SVG_CSP } : {}),
    });
    return res.end(req.method === 'HEAD' ? undefined : found.body);
  } catch {
    return notFound(res, reqPath);
  }
}

/** The web app manifest (core/brand.js `manifestOf`), as application/manifest+json: served with or without a brand */
function sendManifest(req, res, config) {
  const body = JSON.stringify(manifestOf(config.brand, config.title, (rel) => brandAssetFile(config.root, rel)));
  res.writeHead(200, { 'Content-Type': 'application/manifest+json; charset=utf-8', 'Cache-Control': 'no-cache', 'X-Content-Type-Options': 'nosniff' });
  return res.end(req.method === 'HEAD' ? undefined : body);
}

/** The browser modules the config names from the repo: each one's folder may be served (its .js files only) */
function repoModuleDirs(config) {
  const dirs = [];
  for (const s of Object.values(browserSources(config))) {
    if (s && s.module.startsWith('/repo/')) dirs.push(path.posix.dirname(s.module.slice('/repo/'.length)));
  }
  const files = Object.values(config.importMap || {}).map((v) => String(v).slice('/repo/'.length));
  return { dirs: [...new Set(dirs)], files };
}

/**
 * What `/cornfield/config.json` says: only what the browser needs, never the data folder or a path on this machine.
 * `signIn` is false without sign-in, else who is signed in.
 * @param {object} config
 * @param {false | { login: string }} [signIn]
 */
export function clientConfig(config, signIn = false) {
  return {
    name: 'cornfield',
    version: PKG.version,
    // Where cornfield's own docs are: the account menu's Docs link
    docs: PKG.homepage,
    title: config.title,
    links: config.links || [],
    // The theme's names and default, never a file's path (docs/config.md#theme)
    theme: clientTheme(config.theme),
    // The brand's image URLs and name, never a file's path (docs/config.md#brand)
    brand: clientBrand(config.brand, PKG.homepage),
    // Only the labels the config overrides, as text (core/strings.js); the defaults are in the browser
    strings: clientStrings(config.strings),
    // The project's own layers, as plain data of the known keys (core/layers.js; docs/config.md#layers)
    layers: clientLayers(config.layers),
    forge: config.forge ? { type: config.forge.type, url: config.forge.url || (config.forge.type === 'github' ? 'https://github.com' : null), repo: config.forge.repo, mergeMethod: config.forge.mergeMethod || 'merge', ...(config.forge.baseBranch ? { baseBranch: config.forge.baseBranch } : {}), ...(config.approveLands ? { approveLands: true } : {}) } : null,
    // Threads (docs/threads.md): the idea label, or false when `threads: false` turns the Threads tab off
    threads: config.threads === false ? false : { label: ideaLabel(config) },
    // The map's git history is read (spec 0014): the page then offers the History layer, a node's commits and Replay
    history: config.history === true,
    // The project's words (spec 0013 D1), read from its glossary on each ask, as plain data; null when the repo has no glossary
    words: projectWords(config),
    sources: browserSources(config),
    // Agent runs are followed (and marked on the map) where there is a forge and a sign-in (docs/agents.md)
    ...(config.forge && signIn ? { agents: { runs: true } } : {}),
    signIn,
  };
}

/** The registry without what the browser never needs: the env var names a detector matches by */
function publicRegistry(text) {
  const file = JSON.parse(text);
  for (const s of Array.isArray(file.services) ? file.services : []) if (s && s.match && 'env' in s.match) delete s.match.env;
  return JSON.stringify(file);
}

/** How long a Home Assistant answer is reused before the registries are read again */
export const HA_CACHE_MS = 30_000;

/**
 * The server for one repo. It does not listen: `listen(config)` does, where server/bind.js allows.
 * @param {object} config a loaded config (core/config.js `loadConfig`)
 * @param {Parameters<typeof createAuth>[1] & { componentsDir?: string, homeAssistant?: object, hookFetch?: typeof fetch, hookTimer?: { setTimeout: Function, clearTimeout: Function }, landTimer?: { setTimeout: Function, clearTimeout: Function }, specPollTimer?: { setTimeout: Function, clearTimeout: Function } }} [opts] what sign-in reads (`env`, and tests' fakes;
 *   see server/auth.js); the Home Assistant URL and token are read from the same `env`, and `homeAssistant` is what
 *   `homeAssistantHouse` is handed besides them (the tests' fake WebSocket); `hookFetch` and `hookTimer` are the
 *   tests' fake network and clock for the event hooks (server/hooks.js); `landTimer` is the clock of landing on approval (server/lander.js); `specPollTimer` is the clock of the `spec.ready` poll (server/spec-poll.js)
 * @returns {import('node:http').Server}
 */
export function createCornfieldServer(config, opts = {}) {
  const { env = process.env, homeAssistant = {} } = opts;
  const auth = createAuth(config, opts);
  // Hooks listed without a secret (or without sign-in) are a startup error, like a half-configured sign-in
  const hookSettings = hooksSettings(config, env, auth.enabled);
  // Opt-in triggers (agents.on, server/triggers.js) act as the maintainer whose act caused them and read the forge: both need sign-in and a forge
  const triggerList = triggersOf(config);
  if (triggerList.length && !auth.enabled) throw new Error('The config says agents.on, but sign-in is not set up. A trigger requests a run as the maintainer whose act caused it, with their own sign-in, so without sign-in nothing would ever fire: set up sign-in (docs/sign-in.md), or remove agents.on.');
  if (triggerList.length && !(config.forge && hasAdapter(config.forge.type))) throw new Error('The config says agents.on, but there is no forge to ask on. Set up `forge` (docs/config.md#forge), or remove agents.on.');
  // With triggers and no hook listed, the hooks object has no destination: it is only the moments the triggers subscribe to (and the thread look's memory)
  const hooks = hookSettings || triggerList.length
    ? createHooks({ hooks: hookSettings ? config.hooks : [], secret: hookSettings ? hookSettings.secret : randomBytes(32).toString('hex'), fetch: opts.hookFetch, record: (entry) => auth.record(entry), store: auth.store, now: opts.now, publicUrl: config.publicUrl, timer: opts.hookTimer })
    : null;
  hooks?.watchSessions();
  // Landing on approval needs somebody signed in to land as, like the hooks' events: a half-set key is a startup error
  if (config.approveLands && !auth.enabled) throw new Error('The config says proposals.approveLands, but sign-in is not set up. An approval is a signed-in maintainer\'s, and it lands as them, so without sign-in nothing would ever land: set up sign-in (docs/sign-in.md), or remove approveLands.');
  const root = config.root;
  const theme = config.theme || {};
  const csp = cspOf('', theme);
  const themeFile = themeFilesOf(config);
  const brandFile = brandFilesOf(config);
  const repoModules = repoModuleDirs(config);
  const publicHost = config.publicUrl ? new URL(config.publicUrl).hostname : null;
  const publicOrigin = config.publicUrl ? new URL(config.publicUrl).origin : null;
  // The sibling origins that may read and decide a review as the signed-in maintainer (server/embed.js): none unless `embed.origins` lists some
  const embed = createEmbed(config.embed?.origins ?? []);
  // The web components, when built (components/dist; the image builds them, a checkout does not): served at /cornfield/components/, open (server/components.js)
  const components = createComponents({ dir: opts.componentsDir ?? path.join(CORNFIELD_DIR, 'components', 'dist') });
  const where = { root, proposals: config.proposals, worktrees: config.worktrees, worktreeMaxAgeDays: config.worktreeMaxAgeDays, topology: config.topology, dataDir: config.dataDir, publicHost, publicOrigin, embedOrigins: embed.origins };
  const fixtureCache = new Map();
  // The repo's git history, read when first asked for and kept per HEAD and map (core/history.js); only with `history: true`
  const history = config.history === true ? createHistory(root) : null;
  // What the line above Approve says an approval does besides posting (spec 0007 D1, server/decision.js): landing, and the run a trigger asks for
  const approvalRun = triggersOf(config).find(([event]) => event === 'spec.approved');
  const decisionFacts = {
    lands: !!config.approveLands,
    landing: null,
    waiting: null,
    run: approvalRun ? { kind: approvalRun[1].kind, transport: config.agents?.transport ?? 'forge', presence: async () => runnerPresence(await auth.store(), (opts.now ?? Date.now)(), runnerQuietAfterMs(config)) } : null,
  };
  const lander = config.approveLands ? createLander({ config, where, auth, hooks, now: opts.now, timer: opts.landTimer }) : null;
  if (lander) {
    decisionFacts.landing = (n) => lander.pending(n);
    decisionFacts.waiting = (n, sha) => lander.waiting(n, sha);
    // What a restart left waiting: looked at again, in the background
    lander.resume().catch((err) => console.error(`[cornfield] pending landings could not be picked up: ${err instanceof Error ? err.message : err}`));
  }
  // Agent runs (server/agent-runs.js) need a signed-in maintainer to ask as and a forge to ask on; the runs are followed on the spec poll's tick
  const runs = config.forge && auth.enabled && hasAdapter(config.forge.type) ? createRuns({ config, where, auth, hooks, now: opts.now, onAsk: () => specPoll?.start() }) : null;
  // Whether an approval now would ask for a run at all (server/triggers.js): not while a run is open on the PR or the proposal (`run-open`), and
  // not twice for one head (the trigger fires once per head). The line above Approve says so instead of promising a run that will be skipped
  if (decisionFacts.run && runs) {
    decisionFacts.run.already = async (n, slug, headSha) => {
      const open = await runs.openOn({ number: n, refs: { proposal: slug } });
      const fired = !!(await auth.store()).prepare('SELECT 1 FROM thread_seen WHERE repo = ? AND issue = ? AND comment = ?').get(config.forge.repo, n, `trigger:spec.approved:${headSha ?? ''}`);
      return { open: open || null, fired };
    };
  }
  // Push and pull need the same two things a request on the forge does (a maintainer's sign-in to ask as, a forge to check against), and push needs the hook that delivers it
  const transport = config.agents?.transport ?? 'forge';
  if (transport !== 'forge' && !runs) throw new Error(`agents.transport is "${transport}", which needs sign-in and a forge to ask as a maintainer and to check them: set them up (docs/sign-in.md, docs/config.md#forge).`);
  if (transport === 'push' && !hookWants(config, ['agent.requested'])) throw new Error('agents.transport is "push", so a hook must subscribe to agent.requested: add { url, events: ["agent.requested"] } to "hooks" (docs/config.md#hooks). Without one a request would go nowhere.');
  // Triggers subscribe to the hooks' moments and call the runs' own request path; nothing a run produces is wired to them (server/triggers.js)
  if (runs && hooks && triggerList.length) createTriggers({ config, auth, runs, hooks, now: opts.now });
  runs?.resume().catch((err) => console.error(`[cornfield] agent runs could not be picked up: ${err instanceof Error ? err.message : err}`));
  // Looks at the open spec PRs on a timer when a hook wants spec.ready (config `hookPoll`); started when the server listens. The same timer follows
  // agent runs: it is started for them when there is a run to follow, or as one is asked for, and does nothing while there is none
  const specMs = hooks ? specPollMs(config) : null;
  const runsEvery = config.hookPoll === undefined ? DEFAULTS.hookPoll.specs : config.hookPoll.specs;
  const pollMs = specMs ?? (runs && runsEvery !== false ? parseDuration(runsEvery) : null);
  const specPoll = pollMs ? createSpecPoll({ config, where, auth, hooks, runs, specs: specMs !== null, intervalMs: pollMs, now: opts.now, timer: opts.specPollTimer }) : null;
  // On the pull transport, says once (the `runner.offline` hook event) when the last live runner has stopped polling; only if a hook asks for it
  const runnerWatch = runs && transport === 'pull' && hooks && hookWants(config, ['runner.offline'])
    ? createRunnerWatch({ auth, hooks, quietMs: runnerQuietAfterMs(config), now: opts.now, timer: opts.runnerWatchTimer })
    : null;
  let serverClosed = false;
  const proxies = Object.entries(config.proxy || {});
  const houseSource = config.sources.house && (config.sources.house === 'house' || config.sources.house.use === 'house') ? config.sources.house : null;
  // Where the file is is looked at when it is asked for (a link may change, and the file may not be there yet), never kept from now
  const houseRel = houseSource && houseSource.options && houseSource.options.file ? houseSource.options.file : null;
  const haSource = config.sources.house && (config.sources.house === 'home-assistant' || config.sources.house.use === 'home-assistant') ? config.sources.house : null;
  const haOptions = (haSource && typeof haSource === 'object' && haSource.options) || {};
  const haRel = haOptions.file || null;
  let haCache = null; // { until, promise }
  /** Home Assistant's house answer, over the house file's plan and other parts when there is one; reused for HA_CACHE_MS */
  const haHouse = () => {
    const now = Date.now();
    if (haCache && haCache.until > now) return haCache.promise;
    let file = null;
    const haFile = haRel && inside(root, haRel);
    const got = haFile && readPlain(haFile);
    if (got) {
      try { file = JSON.parse(got.body.toString('utf8')); } catch { file = null; }
    }
    const promise = homeAssistantHouse({ url: haOptions.url || env[HA_ENV.url], token: env[HA_ENV.token], file, ...homeAssistant });
    haCache = { until: now + HA_CACHE_MS, promise };
    return promise;
  };

  const page = () => {
    const { imports, preload } = moduleHead('/explorer/main.js', ownFile);
    for (const url of BROWSER_PLUGINS) Object.assign(imports, moduleHead(url, ownFile).imports);
    const importMap = importMapOf(config, imports);
    const html = fs.readFileSync(path.join(EXPLORER_DIR, 'index.html'), 'utf8')
      .replace(/(<link rel="stylesheet" href="|<script (?:type="module" )?src=")(\/explorer\/[\w./-]+)"/g, (_all, tag, url) => `${tag}${versioned(url)}"`)
      .replace('<!--@importmap-->', () => `<script type="importmap">${importMap}</script>`)
      .replace('<html lang="en">', () => themeHtmlTag(theme))
      .replace('<!--@theme-->', () => themeHead(theme)) // a function, so a `$` in a font URL is not a replacement pattern
      .replace('<!--@brand-->', () => [...preload.map((url) => `<link rel="modulepreload" href="${url}" />`), brandHead(config.brand)].join('\n  ')) // after cornfield's stylesheets, which the first paint waits for
      .replace(/<title>[^<]*<\/title>/, () => `<title>${escapeHtml(titleOf(config))}</title>`); // a function: a `$` in a name is not a pattern
    return { html, csp: cspOf(importMap, theme) };
  };

  const server = http.createServer(async (req, res) => {
    try {
      await answer(req, res);
    } catch (err) {
      // The path only: a query can carry what must not be logged (the sign-in's code and state)
      console.error(`[cornfield] ${req.method} ${String(req.url).split('?')[0]}: ${err.stack || err.message}`);
      if (!res.headersSent) sendJson(res, 500, { ok: false, error: 'Something went wrong in cornfield; the log says what.' });
      else res.end();
    }
  });
  server.on('listening', () => {
    runnerWatch?.start();
    if (specMs !== null) specPoll?.start();
    else if (specPoll && runs) {
      // Runs asked for before a restart are followed again from the start
      // (or, with agents.handWritten on, even with none: a request written by hand is found by the same look)
      if (runs.discovers) specPoll.start();
      else runs.hasWork().then((work) => { if (work && !serverClosed) specPoll.start(); }).catch(() => {});
    }
  });
  server.on('close', () => { serverClosed = true; specPoll?.close(); runnerWatch?.close(); lander?.close(); hooks?.close(); auth.close(); });
  return server;

  async function answer(req, res) {
    compressResponse(req, res); // text, JSON, JS, CSS and SVG go out gzipped or brotli'd when the browser accepts it
    res.setHeader('Content-Security-Policy', csp);
    res.setHeader('Referrer-Policy', 'no-referrer');
    res.setHeader('X-Frame-Options', 'DENY');
    // The first thing: before the guard and the proxies, so no route (/healthz included) answers a foreign `Host`
    // One `Host` only (Node keeps the first of several), and a request target in absolute form (`GET http://name/…`),
    // which outranks `Host`, must name an allowed host too
    const hosts = req.rawHeaders.filter((_, i) => i % 2 === 0 && req.rawHeaders[i].toLowerCase() === 'host').length;
    const absolute = /^[a-z][a-z0-9+.-]*:\/\//i.test(req.url || '') ? /^[a-z][a-z0-9+.-]*:\/\/([^/?#]*)/i.exec(req.url)[1] : null;
    const allowedHost = (h) => hostAllowed(h, auth.enabled ? publicHost : null);
    if (hosts !== 1 || !allowedHost(req.headers.host) || (absolute !== null && !allowedHost(absolute))) {
      req.resume();
      res.writeHead(421, { 'Content-Type': 'text/plain; charset=utf-8' });
      return res.end('421 Misdirected Request: cornfield answers only to localhost, or to its public URL when sign-in is on');
    }
    let url;
    try {
      url = new URL(req.url, 'http://localhost');
    } catch {
      res.writeHead(400, { 'Content-Type': 'text/plain' });
      return res.end('400 Bad Request');
    }
    const reqPath = decodePath(url.pathname);
    if (reqPath === null) {
      res.writeHead(400, { 'Content-Type': 'text/plain' });
      return res.end('400 Bad Request');
    }

    // A listed sibling origin (config `embed.origins`) reads the routes server/embed.js names: its headers go on the answer whatever the answer is, and its
    // preflight is answered here, before the guard (a preflight carries no cookie). With no origin listed both are nothing
    const preflight = embed.preflight(req, reqPath);
    if (preflight) {
      req.resume();
      res.writeHead(preflight.status, preflight.headers);
      return res.end();
    }
    for (const [name, value] of Object.entries(embed.headers(req, reqPath))) res.setHeader(name, value);

    // A runner token is good for the runner routes only: on any other route it is refused here, before anything else is looked at
    if (presentedScope(req) === 'runner' && !takesTokens(reqPath, { reviews: REVIEWS_PATH })) return serveStrayRunner(req, res, reqPath, { config, auth, now: opts.now });

    if (reqPath === '/healthz') {
      req.resume();
      return sendJson(res, 200, { ok: true });
    }
    // The review API takes a token, not a session: it is the one route before the guard (and it reads no cookie)
    if (reqPath === REVIEWS_PATH) return serveReviewCall(req, res, { config, where, auth, hooks, lander, now: opts.now });
    // …and so does asking for a run: an agent token, not a session
    // …and a runner asks for work and reports on it with a runner token (the GET of the same path lists the queue)
    const runner = runnerRoute(reqPath);
    if (runner && !(reqPath === REQUESTS_PATH && req.method !== 'GET' && req.method !== 'HEAD')) return serveRunnerCall(req, res, runner, url, { config, auth, runs, now: opts.now });
    if (reqPath === REQUESTS_PATH) return serveAgentCall(req, res, { config, auth, runs, now: opts.now });
    // The web components answer without a session: a browser fetches a module script from another origin without the cookie, and holds nothing secret
    // (it is the published package). The CORS headers for a listed origin are already on the answer; a write to this prefix goes on to the guard as before
    if ((req.method === 'GET' || req.method === 'HEAD') && reqPath.startsWith(COMPONENTS_PREFIX)) return components.serve(req, res, reqPath);
    // The look of the sign-in pages (cornfield's tokens and its sign-in stylesheet, the repo's theme, fonts and brand images) answers without a
    // session: a visitor sees the brand before they are in. Presentation files only, never data (docs/sign-in.md, "What answers without a session")
    if (auth.enabled && (req.method === 'GET' || req.method === 'HEAD')) {
      if (themeFile.has(reqPath)) return sendTheme(req, res, config, themeFile.get(reqPath), reqPath);
      // Only an asset a theme file names in a url(): anything else beside the theme answers 401, as it would without a theme
      if (reqPath.startsWith(THEME_ASSET_PREFIX) && themeAssetsNamed(config, themeFile).has(reqPath.slice(THEME_ASSET_PREFIX.length))) return sendThemeAsset(req, res, config, reqPath);
      if (brandFile.has(reqPath)) return sendBrand(req, res, config, brandFile.get(reqPath), reqPath);
      if (SIGN_IN_FILES.has(reqPath)) return sendFile(req, res, inside(EXPLORER_DIR, path.basename(reqPath)), reqPath);
    }
    const gate = await auth.gate(req, res, reqPath, url);
    if (gate.done) return;
    const signedIn = gate.session ? { login: gate.session.login } : false;

    // Before the proxies: a repo's `/api/` proxy must not swallow the panel's own routes
    if (await serveTokenRoutes(req, res, reqPath, { config, where, auth, session: gate.session, now: opts.now, publicHost, publicOrigin })) return;
    if (await serveRunRoutes(req, res, reqPath, { config, auth, runs, session: gate.session, now: opts.now, publicHost, publicOrigin })) return;
    if (await serveForge(req, res, reqPath, url, { config, where, session: gate.session, auth, hooks, runs, lander, now: opts.now, publicHost, publicOrigin, embedOrigins: embed.origins })) return;
    for (const [prefix, target] of proxies) if (reqPath.startsWith(prefix)) return proxyTo(req, res, target);
    const session = gate.session;
    const forgeFor = session ? () => auth.forgeFor(session) : null;
    const reviewer = session ? { login: session.login, userId: session.userId, repo: config.forge.repo, record: (entry) => auth.record(entry), limits: { auth, now: opts.now }, hooks, lander, decision: decisionFacts } : null;
    if (serveProposals(req, res, reqPath, url, where, forgeFor, reviewer)) return;

    if (req.method !== 'GET' && req.method !== 'HEAD') {
      req.resume();
      res.writeHead(405, { 'Content-Type': 'text/plain', Allow: 'GET, HEAD' });
      return res.end('405 Method Not Allowed');
    }

    if (reqPath === '/' || reqPath === '/index.html') {
      const { html, csp: withMap } = page();
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-cache', 'Content-Security-Policy': withMap });
      return res.end(req.method === 'HEAD' ? undefined : html);
    }
    if (themeFile.has(reqPath)) return sendTheme(req, res, config, themeFile.get(reqPath), reqPath);
    if (reqPath.startsWith(THEME_ASSET_PREFIX)) return sendThemeAsset(req, res, config, reqPath);
    if (brandFile.has(reqPath)) return sendBrand(req, res, config, brandFile.get(reqPath), reqPath);
    if (reqPath === MANIFEST_PATH) return sendManifest(req, res, config);
    if (reqPath === '/cornfield/config.json') return sendJson(res, 200, clientConfig(config, signedIn));
    if (reqPath === '/topology.json') {
      const file = inside(root, config.topology);
      if (!file) return sendJson(res, 404, { error: `${config.topology} is not there yet: run cornfield sync` });
      return sendFile(req, res, file, reqPath);
    }
    if (reqPath === '/api/history') {
      if (!history) return sendJson(res, 404, { ok: false, error: 'History is off. Set history: true in cornfield.config.js to read the repo\'s git history (docs/config.md#history).' });
      const file = inside(root, config.topology);
      const got = file && readPlain(file);
      if (!got) return sendJson(res, 404, { ok: false, error: `${config.topology} is not there yet: run cornfield sync` });
      let topology;
      try { topology = JSON.parse(got.body.toString('utf8')); } catch { return sendJson(res, 422, { ok: false, error: `${config.topology} is not valid JSON` }); }
      try {
        const data = await history.get(topology, `${got.stats.mtimeMs}|${got.stats.size}`);
        return sendJson(res, 200, { ok: true, ...data });
      } catch (err) {
        if (err.code !== 'ENOHISTORY') throw err;
        return sendJson(res, 503, { ok: false, error: err.message });
      }
    }
    if (reqPath === '/topology.cloud.json') {
      const file = inside(root, CLOUD_FILE);
      const got = file && readPlain(file);
      if (!got) return notFound(res, reqPath);
      try {
        const body = publicRegistry(got.body.toString('utf8'));
        res.writeHead(200, JSON_HEADERS);
        return res.end(req.method === 'HEAD' ? undefined : body);
      } catch {
        return sendJson(res, 422, { error: `${CLOUD_FILE} is not valid JSON` });
      }
    }
    if (reqPath === '/cornfield/house.json' && haSource) return sendJson(res, 200, { ok: true, data: await haHouse() });
    if (reqPath === '/cornfield/house.json') {
      const houseFile = houseRel && inside(root, houseRel);
      const got = houseFile && readPlain(houseFile);
      if (!got) return sendJson(res, 404, { ok: false, error: 'No house file is configured (sources.house.options.file)' });
      try {
        const data = JSON.parse(got.body.toString('utf8'));
        const at = data.at || got.stats.mtime.toISOString();
        return sendJson(res, 200, { ok: true, data: { ...data, at } });
      } catch (err) {
        return sendJson(res, 422, { ok: false, error: `The house file is not valid JSON: ${err.message}` });
      }
    }
    if (reqPath === '/topology-fixture.json') {
      const { generateTopology, parseFixtureQuery } = await import('../core/fixture.js');
      let size;
      try {
        size = parseFixtureQuery(url.searchParams);
      } catch (err) {
        res.writeHead(400, { 'Content-Type': 'text/plain; charset=utf-8' });
        return res.end(`400 ${err.message}`);
      }
      const key = `${size.nodes}|${size.edges}|${size.seed}`;
      if (!fixtureCache.has(key)) {
        if (fixtureCache.size >= 3) fixtureCache.delete(fixtureCache.keys().next().value);
        fixtureCache.set(key, JSON.stringify(generateTopology(size)));
      }
      res.writeHead(200, JSON_HEADERS);
      return res.end(req.method === 'HEAD' ? undefined : fixtureCache.get(key));
    }
    if (reqPath.startsWith('/explorer/')) {
      // The name asked for is what must be .js or .css; the file is judged against cornfield's own explorer folder, where that really is
      return sendFile(req, res, ownFile(reqPath), reqPath);
    }
    if (reqPath.startsWith('/core/') || BROWSER_PLUGINS.has(reqPath)) return sendFile(req, res, ownFile(reqPath), reqPath);
    if (reqPath.startsWith('/repo/')) {
      const rel = reqPath.slice('/repo/'.length);
      // The allowlist judges the name asked for, then the file it really is: a .js file, and (unless the import map names it) really inside a listed module folder
      // (each judged by its own real path, so a module folder that is a link inside the repo works). A link in a module folder to anything else in
      // the repo (a .env, a source, a database) is refused like a file that is not there
      const written = named(root, rel);
      const relNorm = written ? path.relative(root, written).split(path.sep).join('/') : null;
      const allowed = relNorm && relNorm.endsWith('.js') && (repoModules.files.includes(relNorm) || repoModules.dirs.some((d) => relNorm.startsWith(`${d}/`)));
      const real = allowed ? inside(root, rel) : null;
      const isModule = real && real.endsWith('.js') && (repoModules.files.includes(relNorm) || repoModules.dirs.some((d) => { const dir = inside(root, d); return !!dir && isUnder(dir, real); }));
      return isModule ? sendFile(req, res, real, reqPath) : notFound(res, reqPath);
    }
    return notFound(res, reqPath);
  }
}

/**
 * Starts the server on the config's port and host, where server/bind.js allows. Resolves with the address it
 * listens on, and whether sign-in guards it.
 * @param {object} config
 * @param {Parameters<typeof createAuth>[1]} [opts]
 * @returns {Promise<{ server: import('node:http').Server, url: string, signIn: boolean }>}
 */
export function listen(config, opts = {}) {
  const signIn = signInSettings(config, opts.env) !== null;
  assertBind(config.host, { signIn, publicUrl: config.publicUrl });
  const server = createCornfieldServer(config, opts);
  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(config.port, config.host, () => {
      const { port } = /** @type {import('node:net').AddressInfo} */ (server.address());
      const host = config.host === '::1' ? '[::1]' : config.host;
      resolve({ server, url: `http://${host}:${port}`, signIn });
    });
  });
}
