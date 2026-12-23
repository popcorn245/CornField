/**
 * @module server/page-head
 *
 * The `<head>` lines a page of cornfield's takes from the config: the brand's favicon and tab colour, the theme's font stylesheets and
 * stylesheets, the named themes on `<html>`. The explorer (server/server.js) and the sign-in pages (server/auth.js) both read them, so a
 * brand and a theme reach the page a signed-out visitor sees as well as the one behind it.
 *
 * And the explorer's own files, so the page loads quickly without a build step (`moduleHead`): it is some 170 small modules, each found only once
 * the one that imports it has arrived.
 */

import fs from 'node:fs';

import { MANIFEST_PATH, brandImages, colorOf } from '../core/brand.js';
import { THEME_NAME, fontUrl } from '../core/theme.js';
import { versionOf } from './files.js';

export const escapeHtml = (v) => String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);

/** The config's theme names that may reach the page: plain ones only (core/theme.js THEME_NAME), and the default when it is one of them */
export function themeNamesOf(theme) {
  const names = Object.keys(theme.names || {}).filter((n) => THEME_NAME.test(n));
  return { names, fallback: theme.default && names.includes(theme.default) ? theme.default : null };
}

/** `<html>` with the named themes on it, for theme-boot.js to read before the first paint */
export function themeHtmlTag(theme) {
  const { names, fallback } = themeNamesOf(theme);
  return names.length ? `<html lang="en" data-theme-names="${names.join(' ')}"${fallback ? ` data-theme-default="${fallback}"` : ''}>` : '<html lang="en">';
}

/**
 * The links that go after cornfield's own stylesheets, in this order: the allow-listed font stylesheets, the repo's theme.css, and the
 * default named theme. explorer/index.html includes theme-boot.js once, after these, so it points that link at the viewer's choice
 * before the first paint. Always links, never inlined CSS.
 */
export function themeHead(theme) {
  const out = [];
  for (const f of theme.fonts || []) {
    const u = fontUrl(f);
    if (u) out.push(`<link rel="stylesheet" href="${escapeHtml(u.href)}" referrerpolicy="no-referrer" />`);
  }
  if (theme.css) out.push('<link rel="stylesheet" href="/cornfield/theme.css" data-corn-theme="css" />');
  const { names, fallback } = themeNamesOf(theme);
  if (names.length) out.push(`<link rel="stylesheet" id="cf-theme-name-css"${fallback ? ` href="/cornfield/theme/${fallback}.css"` : ''} data-corn-theme="name" />`);
  return out.join('\n  ');
}

/**
 * The `<head>` lines of a brand: the favicon, the manifest (always, so any cornfield installs as an app; fetched with the sign-in
 * cookie, since the page is behind it) and the tab colour
 */
export function brandHead(brand, { manifest = true } = {}) {
  const out = [];
  const favicon = brandImages(brand).find((i) => i.key === 'favicon');
  if (favicon) out.push(`<link rel="icon" href="${escapeHtml(favicon.url)}" type="${favicon.type}" />`);
  if (manifest) out.push(`<link rel="manifest" href="${MANIFEST_PATH}" crossorigin="use-credentials" />`);
  const color = colorOf(brand && brand.color);
  if (color) out.push(`<meta name="theme-color" content="${escapeHtml(color)}" />`);
  return out.join('\n  ');
}

const STATIC_IMPORT = /^[ \t]*(?:import|export)\b[^'"`;]*?\bfrom\s*['"]([^'"]+)['"]|^[ \t]*import\s*['"]([^'"]+)['"]/gm;
const LATER_IMPORT = /\bimport\(\s*['"]([^'"]+)['"]\s*\)/g;
const importsKept = new Map(); // a module's real path -> { version, now, later }: what it imports, read again only when it changed

/** What a module imports, as URLs: `now` with it, `later` by `import()` */
function importsOf(real, url, version) {
  const kept = importsKept.get(real);
  if (kept && kept.version === version) return kept;
  const code = fs.readFileSync(real, 'utf8');
  const urls = (re) => [...code.matchAll(re)].map((m) => m[1] || m[2]).filter((s) => /^[./]/.test(s)).map((s) => new URL(s, `http://page${url}`).pathname);
  const found = { version, now: urls(STATIC_IMPORT), later: urls(LATER_IMPORT) };
  importsKept.set(real, found);
  return found;
}

/**
 * The modules a page runs, from the one it starts with, each at a URL that names its version (`?v=`, server/files.js `versionOf`): the browser keeps
 * those for good, so a page loaded again asks for none of them, and a changed file has a new URL at the next load.
 *  - `imports`: for the page's import map, every module by its plain URL, so the modules' own `import './x.js'` finds the version;
 *  - `preload`: the URLs the page needs before it can start, so the browser asks for all of them at once.
 * @param {string} start the first module's URL
 * @param {(url: string) => string|null} fileOf the real file served at a URL, or null when none is
 */
export function moduleHead(start, fileOf) {
  const imports = {};
  const preload = [];
  const seen = new Set();
  const walk = (urls, now) => {
    const next = [];
    const later = [];
    for (const url of urls) {
      if (seen.has(url)) continue;
      seen.add(url);
      const real = fileOf(url);
      const version = real && versionOf(real);
      if (!version) continue;
      imports[url] = `${url}?v=${version}`;
      if (now) preload.push(imports[url]);
      const found = importsOf(real, url, version);
      next.push(...found.now);
      later.push(...found.later);
    }
    if (next.length) walk(next, now);
    if (later.length) walk(later, false);
  };
  walk([start], true);
  return { imports, preload };
}
