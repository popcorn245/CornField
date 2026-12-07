/**
 * @module core/glossary
 *
 * The project's own words (spec 0013 D1, D2): read from the glossary grill-with-docs keeps (its domain-modeling half), in its format.
 *
 *   # Billing                       ← the area: the file's `#` title
 *
 *   What billing is, in a line.
 *
 *   ## Language                     ← the usual heading over the words; any other heading below `#` is a section the words sit under
 *
 *   **Invoice**:
 *   A request for payment for an **Order**, sent to its **Customer** after delivery.
 *   _Avoid_: Bill, payment request
 *   _Name it_: a noun for the paper, never a verb   ← any other `_Label_:` line is a field of the word, kept apart from its meaning
 *
 * One `GLOSSARY.md` at the root, or one per area mapped from a `GLOSSARY-MAP.md` beside it:
 *
 *   # Glossary Map
 *   ## Contexts
 *   - [Billing](./src/billing/GLOSSARY.md): generates invoices
 *
 * A word's id is its name in lower case, a hyphen for each run of spaces (`Order line` is `order-line`). Nodes carry `words`, a list of
 * those ids; `validate` holds them to the glossary and lists, as notes that never fail it, the nodes whose name holds a word or a word to avoid.
 *
 * Pure but for `readGlossary`, which reads only through the repo's reader (core/repo.js): a glossary outside the repo is never read.
 */

import path from 'node:path';
import { quote } from './text.js';
import { MAX_WORDS, holds, nameTokens, single, wordId } from './words.js';

export { MAX_WORDS, nameTokens, wordId };

/** The file a GLOSSARY-MAP.md sits beside: the default glossary's own name */
export const GLOSSARY_FILE = 'GLOSSARY.md';
export const GLOSSARY_MAP_FILE = 'GLOSSARY-MAP.md';
/** At most this many glossary files are read through a map, so a map cannot make validate read without end */
export const MAX_GLOSSARY_FILES = 50;
/** A word's meaning, cut to this many characters */
const MAX_MEANING = 600;
/** A word's labelled lines (`_Name it_: …`): at most this many, each label and text cut to size (core/words.js cuts the page's copy the same) */
export const MAX_FIELDS = 8;
const MAX_FIELD_LABEL = 40;
const MAX_FIELD_TEXT = 300;

const HEADING = /^(#{1,6})\s+(.+?)\s*#*\s*$/;
/** `**Word**:`, `**Word:**`, or `**Word**: meaning on the same line` */
const ENTRY = /^\*\*([^*]+?)(?::\*\*|\*\*\s*:)\s*(.*)$/;
const AVOID = /^_Avoid_\s*:\s*(.*)$/i;
/** Any other italic label: `_Name it_: a finishing verb and the thing` is a field of the word, not part of its meaning */
const FIELD = /^_([^_]+?)_\s*:\s*(.*)$/;
const BOLD = /\*\*([^*]+?)\*\*/g;

/** The words to avoid on an `_Avoid_:` line: comma-separated, a trailing full stop dropped */
const avoidList = (text) => text.replace(/\.\s*$/, '').split(',').map((s) => s.trim()).filter(Boolean);

/**
 * One glossary file's words.
 * @param {string} text the file, LF line endings
 * @param {string} file its path in the repo, for messages and for each word
 * @returns {{ area: string|null, words: { id: string, name: string, meaning: string, avoid: string[], fields: { label: string, text: string }[], area: string|null, section: string|null, file: string, named: string[] }[], problems: string[] }}
 *   `fields` are the word's other `_Label_: text` lines, in file order; `named` are the bold words its meaning and fields name (ids), before they are checked against the glossary
 */
export function parseGlossary(text, file = GLOSSARY_FILE) {
  const words = [];
  const problems = [];
  let area = null;
  let section = null;
  let cur = null;
  let inFence = false;
  const close = () => {
    if (!cur) return;
    cur.meaning = cur.meaning.join(' ').replace(/\s+/g, ' ').trim().slice(0, MAX_MEANING);
    cur.fields = cur.fields.slice(0, MAX_FIELDS);
    const bold = [cur.meaning, ...cur.fields.map((f) => f.text)].flatMap((t) => [...t.matchAll(BOLD)]);
    cur.named = [...new Set(bold.map((m) => wordId(m[1])).filter((id) => id && id !== cur.id))];
    if (!cur.meaning) problems.push(`${file}: the word ${quote(cur.name)} has no meaning.`);
    words.push(cur);
    cur = null;
  };
  for (const raw of String(text).split('\n')) {
    const line = raw.trim();
    if (line.startsWith('```')) { inFence = !inFence; close(); continue; }
    if (inFence) continue;
    const h = HEADING.exec(line);
    if (h) {
      close();
      if (h[1].length === 1) { if (area === null) area = h[2]; section = null; }
      else section = /^language$/i.test(h[2]) ? null : h[2];
      continue;
    }
    const e = ENTRY.exec(line);
    if (e) {
      close();
      const name = e[1].trim();
      const id = wordId(name);
      if (!id) { problems.push(`${file}: ${quote(name)} has no letters or digits to make a word's id of.`); continue; }
      cur = { id, name, meaning: e[2] ? [e[2]] : [], avoid: [], fields: [], area, section, file, named: [] };
      continue;
    }
    if (!cur) continue;
    if (line === '') { if (cur.meaning.length || cur.avoid.length || cur.fields.length) close(); continue; }
    const a = AVOID.exec(line);
    if (a) { cur.avoid.push(...avoidList(a[1])); continue; }
    const f = FIELD.exec(line);
    if (f) {
      const label = f[1].replace(/\s+/g, ' ').trim().slice(0, MAX_FIELD_LABEL);
      const fieldText = f[2].replace(/\s+/g, ' ').trim().slice(0, MAX_FIELD_TEXT);
      if (label && fieldText) cur.fields.push({ label, text: fieldText });
      continue;
    }
    cur.meaning.push(line);
  }
  close();
  return { area, words, problems };
}

/**
 * The areas a GLOSSARY-MAP.md lists under its `## Contexts` heading (any list of links counts when it has no such heading).
 * @param {string} text
 * @returns {{ name: string, href: string, about: string }[]}
 */
export function parseGlossaryMap(text) {
  const out = [];
  let inContexts = null; // null: no `##` heading seen yet
  for (const raw of String(text).split('\n')) {
    const line = raw.trim();
    const h = HEADING.exec(line);
    if (h && h[1].length === 2) { inContexts = /^contexts$/i.test(h[2]); continue; }
    if (inContexts === false) continue;
    const m = /^[-*+]\s+\[([^\]]+)\]\(([^)\s]+)\)\s*:?\s*(.*)$/.exec(line);
    if (m) out.push({ name: m[1].trim(), href: m[2].trim(), about: m[3].trim() });
  }
  return out;
}

/**
 * The repo's glossary: the file the config names, and every area its GLOSSARY-MAP.md lists. `null` when the repo has neither (no Words layer).
 * Read only through the repo's reader: a glossary a map links outside the repo, or a link out of it, is not read, and a problem says so.
 * @param {{ exists: (rel: string) => boolean, read: (rel: string) => string, inside?: (rel: string) => boolean }} io core/repo.js `repoReader`
 * @param {string} [glossary] the config's `words.glossary`
 * @returns {null | { words: object[], files: string[], problems: string[] }}
 */
export function readGlossary(io, glossary = GLOSSARY_FILE) {
  const dir = path.posix.dirname(glossary);
  const mapRel = dir === '.' ? GLOSSARY_MAP_FILE : `${dir}/${GLOSSARY_MAP_FILE}`;
  const problems = [];
  const files = [];
  if (io.exists(glossary)) files.push(glossary);
  if (io.exists(mapRel)) {
    for (const ctx of parseGlossaryMap(io.read(mapRel))) {
      if (/^[a-z][a-z0-9+.-]*:/i.test(ctx.href) || ctx.href.startsWith('/')) { problems.push(`${mapRel} links ${quote(ctx.href)} for ${quote(ctx.name)}: a glossary is a path inside the repo, so it is not read.`); continue; }
      const rel = path.posix.normalize(path.posix.join(dir, ctx.href.split('#')[0]));
      if (rel.startsWith('../') || rel === '..') { problems.push(`${mapRel} links ${quote(ctx.href)} for ${quote(ctx.name)}, which is outside the repo, so it is not read.`); continue; }
      if (files.includes(rel)) continue;
      if (!io.exists(rel)) {
        if (io.inside && !io.inside(rel)) problems.push(`${mapRel} links ${quote(ctx.href)} for ${quote(ctx.name)}, which leads outside the repo, so it is not read.`);
        else problems.push(`${mapRel} links ${quote(ctx.href)} for ${quote(ctx.name)}, which is not in the repo.`);
        continue;
      }
      if (files.length >= MAX_GLOSSARY_FILES) { problems.push(`${mapRel} lists more than ${MAX_GLOSSARY_FILES} glossaries; only the first ${MAX_GLOSSARY_FILES} are read.`); break; }
      files.push(rel);
    }
  }
  if (!files.length) return io.exists(mapRel) ? { words: [], files: [], problems } : null;
  const words = [];
  const seen = new Map();
  for (const rel of files) {
    let parsed;
    try { parsed = parseGlossary(io.read(rel), rel); } catch (err) { problems.push(`${rel} could not be read: ${err.message}`); continue; }
    problems.push(...parsed.problems);
    for (const w of parsed.words) {
      if (seen.has(w.id)) { problems.push(`${rel}: the word ${quote(w.name)} is also in ${seen.get(w.id)}; a word is in one glossary.`); continue; }
      if (words.length >= MAX_WORDS) { problems.push(`The glossary has more than ${MAX_WORDS} words; only the first ${MAX_WORDS} are read.`); break; }
      seen.set(w.id, rel);
      words.push(w);
    }
  }
  // The words a meaning names in bold, kept only when the glossary holds them: those are the related words.
  // A plural names its word too (`**Quests**` is `quest`, `**Pull requests**` is `pull-request`)
  const ids = new Set(words.map((w) => w.id));
  const known = (id) => {
    if (ids.has(id)) return id;
    const parts = id.split('-');
    const one = [...parts.slice(0, -1), single(parts.at(-1))].join('-');
    return ids.has(one) ? one : null;
  };
  const out = words.map(({ named, ...w }) => ({ ...w, related: [...new Set(named.map(known).filter((id) => id && id !== w.id))] }));
  return { words: out, files, problems };
}

/**
 * What the page is sent of the glossary (`/cornfield/config.json`, spec 0013 step 1): each word as plain data, never a path outside the repo.
 * @param {null | { words: object[] }} glossary
 */
export function clientWords(glossary) {
  if (!glossary) return null;
  return glossary.words.map((w) => ({ id: w.id, name: w.name, meaning: w.meaning, avoid: w.avoid, fields: w.fields, area: w.area, section: w.section, related: w.related, file: w.file }));
}

/**
 * What `validate` says of the nodes' words against the glossary.
 *  - `errors`: a node's `words` that is not a list of the glossary's ids (an unknown word is an error, as an unknown type is).
 *  - `notes`: suggestions, never applied: a node whose name holds a word it does not carry, or a word to avoid (spec 0013 D2).
 * @param {{ nodes: any[] }} topology
 * @param {null | { words: { id: string, name: string, avoid: string[] }[] }} glossary
 * @returns {{ errors: string[], notes: string[], avoided: { node: string, word: string, used: string }[] }}
 */
export function nodeWordProblems(topology, glossary) {
  const errors = [];
  const notes = [];
  const avoided = [];
  const words = glossary ? glossary.words : [];
  const ids = new Set(words.map((w) => w.id));
  for (const n of topology.nodes || []) {
    if (n.words === undefined) continue;
    if (!Array.isArray(n.words) || !n.words.every((w) => typeof w === 'string')) { errors.push(`Node ${quote(n.id)} has 'words' that is not a list of word ids.`); continue; }
    if (!glossary) { if (n.words.length) errors.push(`Node ${quote(n.id)} has words (${n.words.map(quote).join(', ')}), but the repo has no glossary (docs/config.md#words).`); continue; }
    for (const w of n.words) if (!ids.has(w)) errors.push(`Node ${quote(n.id)} has the word ${quote(w)}, which is not in the glossary.`);
  }
  if (!glossary) return { errors, notes, avoided };
  const tokensOf = words.map((w) => ({ w, name: nameTokens(w.name), avoid: w.avoid.map((a) => ({ a, t: nameTokens(a) })) }));
  for (const n of topology.nodes || []) {
    const have = [...new Set([...nameTokens(n.label), ...nameTokens(n.id)])];
    const carried = new Set(Array.isArray(n.words) ? n.words : []);
    for (const { w, name, avoid } of tokensOf) {
      for (const { a, t } of avoid) {
        if (holds(have, t)) { avoided.push({ node: n.id, word: w.id, used: a }); notes.push(`  suggestion: ${quote(n.id)} uses ${quote(a)}, a word to avoid; the glossary says ${quote(w.name)}.`); break; }
      }
      if (!carried.has(w.id) && holds(have, name)) notes.push(`  suggestion: ${quote(n.id)} could carry the word ${quote(w.id)} (its name holds ${quote(w.name)}).`);
    }
  }
  return { errors, notes, avoided };
}
