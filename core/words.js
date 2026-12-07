/**
 * @module core/words
 *
 * The project's words as the page and `validate` both use them (spec 0013): a word's id, the tokens of a node's name, whether a name holds a word,
 * and the glossary the page is sent, checked before anything draws it. It imports nothing that is Node's, so the browser loads this same file
 * (core/glossary.js reads the glossary from the repo, and is Node's).
 *
 *   wordId(name)                    a word's id: `Order line` is `order-line`
 *   nameTokens(text)                a name's tokens, lower case: `InvoiceLine` and `invoice_lines` are invoice, line(s)
 *   holds(have, want)               whether the token run `want` is in `have`, a plural meeting its single
 *   clientGlossary(raw)             the words as the page takes them from /cornfield/config.json, or null: every field checked and cut to size
 *   wordsOfNode(node, glossary)     the words a node carries that the glossary holds
 *   avoidedBy(node, glossary)       the words to avoid a node's name uses: `[{ word, used }]`
 *   wordsParam(value, glossary)     `?words=invoice,payment`: the ids the glossary holds, the rest dropped
 */

/** At most this many words, over every glossary file and in the page */
export const MAX_WORDS = 2000;
/** At most this many words picked at once (`?words=`, the `words` property) */
export const MAX_PICKED = 12;

/** A word's id: its name in lower case, a hyphen for each run of spaces or hyphens, nothing but letters, digits and hyphens */
export function wordId(name) {
  return String(name).normalize('NFKC').toLowerCase().trim().replace(/[^\p{L}\p{N}\s-]+/gu, '').replace(/[\s-]+/g, '-').replace(/^-+|-+$/g, '');
}

/**
 * The tokens of a node's name, for matching words against it: its label and id split at anything but letters and digits,
 * and at a lower-to-upper case change (`InvoiceLine` is invoice, line), in lower case.
 */
export function nameTokens(text) {
  return String(text || '')
    .replace(/([\p{Ll}\p{N}])(\p{Lu})/gu, '$1 $2')
    .toLowerCase()
    .split(/[^\p{L}\p{N}]+/u)
    .filter(Boolean);
}

/** A token's single form, so `invoices` meets `invoice` (only the plain English plural: -s, -es, -ies) */
export const single = (t) => (t.length > 4 && t.endsWith('ies') ? `${t.slice(0, -3)}y` : t.length > 3 && /(ss|sh|ch|x)es$/.test(t) ? t.slice(0, -2) : t.length > 3 && t.endsWith('s') && !t.endsWith('ss') ? t.slice(0, -1) : t);

/** Whether the token run `want` (a word's name, as tokens) appears in `have`, each token compared in its single form */
export function holds(have, want) {
  if (!want.length || want.length > have.length) return false;
  const h = have.map(single);
  const w = want.map(single);
  for (let i = 0; i + w.length <= h.length; i++) if (w.every((t, j) => h[i + j] === t)) return true;
  return false;
}

const ID = /^[\p{L}\p{N}](?:[\p{L}\p{N}-]{0,78}[\p{L}\p{N}])?$/u;
const text = (v, max) => (typeof v === 'string' ? v.replace(/\s+/g, ' ').trim().slice(0, max) : '');
const orNull = (v, max) => { const s = text(v, max); return s || null; };
/** A meaning as it reads: the glossary's bold (`**Order**`, how it names a related word) is the word alone; the related words are listed on their own */
const plain = (v) => (typeof v === 'string' ? v.replace(/\*\*([^*]+?)\*\*/g, '$1') : v);

/** At most this many labelled lines (`_Name it_: …`) a word, each label and text cut to size */
export const MAX_FIELDS = 8;

/** A word's labelled lines as the page takes them: `{ label, text }` each, the bold read plain, empty ones dropped */
const fieldsOf = (v) => (Array.isArray(v) ? v : [])
  .filter((f) => f && typeof f === 'object')
  .map((f) => ({ label: text(f.label, 40), text: text(plain(f.text), 300) }))
  .filter((f) => f.label && f.text)
  .slice(0, MAX_FIELDS);

/**
 * The glossary as the page takes it (`config.words`, core/glossary.js `clientWords`): a list of words, each checked and cut to size, the ids
 * unique, the related words only the ones the glossary holds. Anything else is no glossary (null): the page then has no Words layer.
 * Each word also gets the tokens its name and its words to avoid are matched with.
 * @param {unknown} raw
 * @returns {null | { list: Word[], byId: Map<string, Word> }}
 *
 * @typedef {{ id: string, name: string, meaning: string, avoid: string[], fields: { label: string, text: string }[], area: string|null, section: string|null, related: string[], file: string,
 *   tokens: string[], avoidTokens: { a: string, t: string[] }[] }} Word
 */
export function clientGlossary(raw) {
  if (!Array.isArray(raw) || !raw.length) return null;
  const list = [];
  const byId = new Map();
  for (const w of raw.slice(0, MAX_WORDS)) {
    if (!w || typeof w !== 'object' || typeof w.id !== 'string' || !ID.test(w.id) || byId.has(w.id)) continue;
    const name = text(w.name, 120);
    if (!name) continue;
    const avoid = (Array.isArray(w.avoid) ? w.avoid : []).map((a) => text(a, 80)).filter(Boolean).slice(0, 20);
    const word = {
      id: w.id, name, meaning: text(plain(w.meaning), 600), avoid, fields: fieldsOf(w.fields), area: orNull(w.area, 120), section: orNull(w.section, 120),
      related: (Array.isArray(w.related) ? w.related : []).filter((r) => typeof r === 'string' && ID.test(r)).slice(0, 40),
      file: text(w.file, 300),
      tokens: nameTokens(name), avoidTokens: avoid.map((a) => ({ a, t: nameTokens(a) })).filter((x) => x.t.length),
    };
    list.push(word);
    byId.set(word.id, word);
  }
  if (!list.length) return null;
  for (const w of list) w.related = [...new Set(w.related.filter((r) => r !== w.id && byId.has(r)))];
  return { list, byId };
}

/** The words a node carries (`words`) that the glossary holds, each once, in its order */
export function wordsOfNode(node, glossary) {
  if (!glossary || !node || !Array.isArray(node.words)) return [];
  return [...new Set(node.words.filter((w) => typeof w === 'string' && glossary.byId.has(w)))];
}

/**
 * The words to avoid a node's name uses (its label or its id): for each word of the glossary, the first of its words to avoid the name holds.
 * @returns {{ word: string, used: string }[]}
 */
export function avoidedBy(node, glossary) {
  if (!glossary || !node) return [];
  const have = [...new Set([...nameTokens(node.label), ...nameTokens(node.id)])];
  const out = [];
  for (const w of glossary.list) {
    const hit = w.avoidTokens.find((x) => holds(have, x.t));
    if (hit) out.push({ word: w.id, used: hit.a });
  }
  return out;
}

/** `?words=invoice,payment` (or a list): the ids the glossary holds, each once, at most MAX_PICKED; a word it does not hold is dropped, never drawn */
export function wordsParam(value, glossary) {
  if (!glossary || value == null) return [];
  const parts = Array.isArray(value) ? value : String(value).split(',');
  const out = [];
  for (const p of parts) {
    if (typeof p !== 'string') continue;
    const id = wordId(p);
    if (glossary.byId.has(id) && !out.includes(id)) out.push(id);
    if (out.length >= MAX_PICKED) break;
  }
  return out;
}
