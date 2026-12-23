/**
 * Computed styles without the repeated work, for the tests that run axe on the page.
 *
 * axe reads the computed style of every element. happy-dom works each one out from the root down: for an element ten
 * levels deep it tries every rule of the page on all ten, and starts again for the element beside it. With the
 * explorer's stylesheets that was nearly all of an audit's time (one file took 5 of the suite's 8 minutes).
 *
 * While an audit runs, two things a browser does are done here too. The rules an element matches are kept, so its
 * children do not ask again; and a rule is tried on an element only when the element has the id, class or tag the rule
 * ends in. happy-dom still does the matching and the cascade. Nothing is kept after the audit, and axe itself reads a
 * style once per run, so an audit sees what it saw before (quick-styles.test.js compares the two on the whole page).
 */
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const lib = path.resolve(import.meta.dirname, '../../node_modules/happy-dom/lib');
const load = async (file) => (await import(/* @vite-ignore */ pathToFileURL(path.join(lib, file)).href)).default;
const Computed = await load('css/declaration/computed-style/CSSStyleDeclarationComputedStyle.js');
const Parser = await load('css/declaration/css-parser/CSSStyleDeclarationCSSParser.js');
const MediaQueryList = await load('match-media/MediaQueryList.js');

const { window: WINDOW } = await import(pathToFileURL(path.join(lib, 'PropertySymbol.js')).href); // happy-dom's own window: the global one is vitest's copy, which media queries cannot be asked of

const STYLE = 1;
const MEDIA = 4;

/**
 * What an element must have to match a selector, one entry per comma: `#id`, `.class` or `tag` of the part the
 * selector ends in. Null when that cannot be told (`*`, `:is(...)`, an escape), so the rule is tried on everything.
 */
export function endsIn(selector) {
  if (selector.includes('\\') || selector.includes(':host')) return null;
  let plain = selector.replace(/"[^"]*"|'[^']*'/g, '').replace(/\[[^\]]*\]/g, '');
  for (let was = ''; was !== plain;) { was = plain; plain = plain.replace(/\([^()]*\)/g, ''); }
  const out = [];
  for (const one of plain.split(',')) {
    const last = one.trim().split(/[\s>+~]+/).pop();
    const found = /#[\w-]+/.exec(last) || /\.[\w-]+/.exec(last) || /^[a-z][\w-]*/i.exec(last);
    if (!found) return null;
    out.push(/^[#.]/.test(found[0]) ? found[0] : found[0].toLowerCase());
  }
  return out;
}

const ends = new Map(); // a selector -> endsIn(selector): the same stylesheets are read by every audit
const endsOf = (selector) => {
  if (!ends.has(selector)) ends.set(selector, endsIn(selector));
  return ends.get(selector);
};

/** A sheet's rules in order, those of the @media blocks that apply included, and where each key's rules are */
function indexOf(cssRules, window) {
  const rules = [];
  const byKey = new Map();
  const always = [];
  const add = (list) => {
    for (const rule of list) {
      if (rule.type === MEDIA) {
        if (new MediaQueryList({ window, media: rule.conditionText, rootFontSize: 16 }).matches) add(rule.cssRules);
        continue;
      }
      const at = rules.push(rule) - 1;
      const keys = rule.type === STYLE && rule.selectorText ? endsOf(rule.selectorText) : null;
      if (!keys) { always.push(at); continue; }
      for (const k of new Set(keys)) {
        if (!byKey.has(k)) byKey.set(k, []);
        byKey.get(k).push(at);
      }
    }
  };
  add(cssRules);
  return { rules, byKey, always };
}

/** The rules worth trying on an element, in the sheet's order */
function worthTrying({ rules, byKey, always }, element) {
  const at = new Set(always);
  const keys = [element.localName.toLowerCase(), ...[...element.classList].map((c) => `.${c}`)];
  if (element.id) keys.push(`#${element.id}`);
  for (const k of keys) for (const i of byKey.get(k) || []) at.add(i);
  return [...at].sort((a, b) => a - b).map((i) => rules[i]);
}

/** Runs an audit with quick computed styles; `run` may be async, and must not change the page */
export async function withQuickStyles(run) {
  const { parseCSSRules } = Computed.prototype;
  const { parse } = Parser;
  const sheets = new Map(); // a sheet's rules -> { index, matched: element -> the texts of the rules it matched }
  const parsed = new Map(); // a text -> its declarations
  let inside = false; // parseCSSRules calls itself for a rule that holds rules: only the outer call is ours

  Computed.prototype.parseCSSRules = function (options) {
    if (inside || options.hostElement || options.scopeElement) return parseCSSRules.call(this, options);
    let sheet = sheets.get(options.cssRules);
    if (!sheet) sheets.set(options.cssRules, (sheet = { index: indexOf(options.cssRules, this.element[WINDOW]), matched: new Map() }));
    inside = true;
    try {
      for (const { element, cssTexts } of options.elements) {
        let texts = sheet.matched.get(element);
        if (!texts) {
          texts = [];
          parseCSSRules.call(this, { ...options, cssRules: worthTrying(sheet.index, element), elements: [{ element, cssTexts: texts }] });
          sheet.matched.set(element, texts);
        }
        cssTexts.push(...texts);
      }
    } finally {
      inside = false;
    }
  };
  Parser.parse = function (text) {
    if (!parsed.has(text)) parsed.set(text, parse.call(this, text));
    return parsed.get(text);
  };
  try {
    return await run();
  } finally {
    Computed.prototype.parseCSSRules = parseCSSRules;
    Parser.parse = parse;
  }
}
