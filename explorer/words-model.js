/**
 * @module explorer/words-model
 *
 * What the Words layer, the dictionary and the node panel say of the project's words (spec 0013 D3, D4, D5), as plain data and markup. Pure: it
 * reads the glossary (core/words.js `clientGlossary`) and the nodes, never the instance. Everything the glossary or the map holds goes into the
 * markup escaped.
 *
 *   WORDS_LAYER                       the key of the layer in the Layers menu and `state.activeLayers`
 *   wordIndex(glossary, nodes)        for each word: the nodes that carry it and the nodes whose name uses one of its words to avoid
 *   pickOf(ids, index)                what a pick lights: the words, the nodes tied to them, the ones tied for a word to avoid
 *   pickLine(pick, glossary)          the bar's words: `Invoice: 6 nodes tied, 1 says a word to avoid`
 *   wordsRowOf(glossary, index, color, { open })   the Layers menu's row under Overlays, with Dictionary on it
 *   chipsOf(node, glossary, index)    a node's chips on the map: its words, then the words to avoid its name uses (`⚠ bill`)
 *   avoidNotice(index, glossary)      the dictionary's head: `1 node uses a word to avoid.` and a line per node
 *   findWords(glossary, query)        a word by its name, its meaning or a word to avoid, the name's matches first
 *   shelfHtml(glossary, index, ctx)   the dictionary's This project shelf: the words by area and section
 *   wordsSectionHtml(node, glossary, index, { thread })   the node panel's Words section
 *   threadDraft(node, word, used)     what Start a thread about this word fills the New idea form with
 */

import { escapeHtml as esc } from '../core/text.js';
import { avoidedBy, wordsOfNode } from '../core/words.js';
import { sectionHtml } from './panel-model.js';

export const WORDS_LAYER = 'words';
/** The dictionary lists at most this many nodes under a word before "and N more" */
export const TAGGED_CAP = 12;

const plural = (n, one, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

/**
 * For each word, the nodes that carry it (`tagged`) and the nodes whose name uses one of its words to avoid (`avoided`: node id -> the word used);
 * for each node, the words to avoid its name uses. Worked out once per map and glossary.
 * @param {ReturnType<typeof import('../core/words.js').clientGlossary>} glossary
 * @param {{ id: string, label?: string, words?: unknown }[]} nodes
 */
export function wordIndex(glossary, nodes) {
  /** @type {Map<string, { tagged: string[], avoided: Map<string, string> }>} */
  const byWord = new Map();
  /** @type {Map<string, { word: string, used: string }[]>} */
  const avoidOf = new Map();
  if (!glossary) return { byWord, avoidOf, avoiding: 0 };
  for (const w of glossary.list) byWord.set(w.id, { tagged: [], avoided: new Map() });
  for (const n of nodes || []) {
    if (!n || typeof n.id !== 'string') continue;
    for (const id of wordsOfNode(n, glossary)) byWord.get(id).tagged.push(n.id);
    const avoid = avoidedBy(n, glossary);
    if (avoid.length) avoidOf.set(n.id, avoid);
    for (const a of avoid) byWord.get(a.word).avoided.set(n.id, a.used);
  }
  return { byWord, avoidOf, avoiding: avoidOf.size };
}

/**
 * What picking words lights: the nodes that carry one of them, and the nodes tied in the warning colour because their name uses one of its words to avoid.
 * @param {string[]} ids the picked words (the glossary holds each)
 * @param {ReturnType<typeof wordIndex>} index
 * @returns {null | { words: string[], nodes: Set<string>, avoid: Set<string>, ties: { word: string, node: string, avoid: boolean }[] }}
 */
export function pickOf(ids, index) {
  const words = (ids || []).filter((id) => index.byWord.has(id));
  if (!words.length) return null;
  const nodes = new Set();
  const avoid = new Set();
  const ties = [];
  for (const w of words) {
    const it = index.byWord.get(w);
    for (const n of it.tagged) { nodes.add(n); ties.push({ word: w, node: n, avoid: false }); }
    for (const n of it.avoided.keys()) { if (!it.tagged.includes(n)) { avoid.add(n); ties.push({ word: w, node: n, avoid: true }); } }
  }
  return { words, nodes, avoid, ties };
}

/** The bar's words while words are picked: `Invoice: 6 nodes tied, 1 says a word to avoid` (two words: `Invoice, Payment: …`) */
export function pickLine(pick, glossary) {
  if (!pick) return '';
  const names = pick.words.map((id) => glossary.byId.get(id).name).join(', ');
  const tied = pick.nodes.size + pick.avoid.size;
  return `${names}: ${plural(tied, 'node')} tied${pick.avoid.size ? `, ${pick.avoid.size} ${pick.avoid.size === 1 ? 'says' : 'say'} a word to avoid` : ''}`;
}

/** The Layers menu's row under Overlays: the number of words, and Dictionary on it, pressed while the dictionary is open */
export function wordsRowOf(glossary, index, color, { open = false } = {}) {
  const n = glossary ? glossary.list.length : 0;
  const action = { name: 'words-dictionary', label: 'Dictionary', pressed: open === true, title: 'The project\'s words, their meanings and the nodes that carry them' };
  const avoid = index && index.avoiding ? `, ${index.avoiding} ⚠` : '';
  return { key: WORDS_LAYER, label: 'Words', color, overlay: true, countText: `${plural(n, 'word')}${avoid}`, action, desc: 'Each node\'s words under its name, from the project\'s glossary; a word to avoid in the warning colour. Picking a word ties the nodes that carry it.' };
}

/**
 * A node's chips on the map: the words it carries, then each word to avoid its name uses (`⚠ bill`), in the warning colour.
 * @returns {{ word: string, text: string, avoid: boolean }[]}
 */
export function chipsOf(node, glossary, index) {
  if (!glossary || !node) return [];
  const out = wordsOfNode(node, glossary).map((id) => ({ word: id, text: id, avoid: false }));
  for (const a of index.avoidOf.get(node.id) || []) out.push({ word: a.word, text: a.used.toLowerCase(), avoid: true });
  return out;
}

/**
 * The dictionary's head while a node uses a word to avoid: `1 node uses a word to avoid.` and a line for each (`bills says “bill”; this project says Invoice.`).
 * @returns {string} markup, '' when none does
 */
export function avoidNotice(index, glossary, labelOf = (id) => id, max = 5) {
  if (!glossary || !index.avoiding) return '';
  const lines = [];
  for (const [node, list] of index.avoidOf) {
    for (const a of list) lines.push(`<li><button type="button" class="hx-textbtn" data-corn="text-link" data-word-node="${esc(node)}">${esc(labelOf(node))}</button> says “${esc(a.used.toLowerCase())}”; this project says <button type="button" class="hx-textbtn" data-corn="text-link" data-word-pick="${esc(a.word)}">${esc(glossary.byId.get(a.word).name)}</button>.</li>`);
  }
  const more = lines.length > max ? `<li class="hx-faint">… and ${lines.length - max} more</li>` : '';
  return `<div class="hx-dict-notice" data-corn="notice"><p><span aria-hidden="true">⚠</span> ${esc(plural(index.avoiding, 'node'))} ${index.avoiding === 1 ? 'uses' : 'use'} a word to avoid.</p><ul>${lines.slice(0, max).join('')}${more}</ul></div>`;
}

/** A word by its name, its meaning or one of its words to avoid: the name's matches first, then the rest, each in the glossary's order */
export function findWords(glossary, query) {
  if (!glossary) return [];
  const q = String(query || '').trim().toLowerCase();
  if (!q) return glossary.list.slice();
  const name = [];
  const rest = [];
  for (const w of glossary.list) {
    if (w.name.toLowerCase().includes(q) || w.id.includes(q)) name.push(w);
    else if (w.meaning.toLowerCase().includes(q) || w.avoid.some((a) => a.toLowerCase().includes(q))) rest.push(w);
  }
  return [...name, ...rest];
}

/** A word's heading in the dictionary: its area, and its section under it (`Billing · Invoices`), or none */
const placeOf = (w) => [w.area, w.section].filter(Boolean).join(' · ');

/**
 * The dictionary's This project shelf: the words found, grouped by area and section in the glossary's order. Each word is a button that picks it
 * (pressed while picked); a picked word also shows its words to avoid, the nodes tagged with it (each selects its node) and the related words.
 * @param {ReturnType<typeof import('../core/words.js').clientGlossary>} glossary
 * @param {ReturnType<typeof wordIndex>} index
 * @param {{ query?: string, picked?: string[], labelOf?: (id: string) => string }} [ctx]
 */
export function shelfHtml(glossary, index, { query = '', picked = [], labelOf = (id) => id } = {}) {
  const found = findWords(glossary, query);
  if (!found.length) return `<p class="hx-faint" data-corn="empty">${query ? `No word matches “${esc(query)}”.` : 'The glossary has no words.'}</p>`;
  const groups = new Map();
  for (const w of found) {
    const key = query ? '' : placeOf(w);
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(w);
  }
  const wordHtml = (w) => {
    const it = index.byWord.get(w.id) || { tagged: [], avoided: new Map() };
    const on = picked.includes(w.id);
    const head = `<button type="button" class="hx-dict-word" data-corn="row" data-word-pick="${esc(w.id)}" aria-pressed="${on}"><span class="hx-dict-name">${esc(w.name)}</span><span class="hx-dict-count">${esc(plural(it.tagged.length, 'node'))}</span></button>`;
    const meaning = w.meaning ? `<p class="hx-dict-meaning">${esc(w.meaning)}</p>` : '';
    if (!on) return `<li class="hx-dict-entry" data-word="${esc(w.id)}">${head}${meaning}</li>`;
    const avoid = w.avoid.length ? `<div class="hx-dict-part"><h4>Avoid</h4><p>${w.avoid.map((a) => `<span class="hx-word-chip hx-word-chip--avoid">${esc(a)}</span>`).join(' ')}</p></div>` : '';
    const tagged = it.tagged.length ? `<div class="hx-dict-part"><h4>Tagged on</h4><ul class="hx-dict-nodes">${it.tagged.slice(0, TAGGED_CAP).map((n) => `<li><button type="button" class="hx-textbtn" data-corn="text-link" data-word-node="${esc(n)}">${esc(labelOf(n))}</button></li>`).join('')}${it.tagged.length > TAGGED_CAP ? `<li class="hx-faint">… and ${it.tagged.length - TAGGED_CAP} more</li>` : ''}</ul></div>` : '<div class="hx-dict-part"><p class="hx-faint">No node carries this word yet.</p></div>';
    const saying = [...it.avoided].filter(([n]) => !it.tagged.includes(n));
    const warn = saying.length ? `<div class="hx-dict-part"><h4>Says a word to avoid</h4><ul class="hx-dict-nodes">${saying.slice(0, TAGGED_CAP).map(([n, used]) => `<li><button type="button" class="hx-textbtn hx-word-avoid" data-corn="text-link" data-word-node="${esc(n)}">${esc(labelOf(n))}</button> <span class="hx-faint">“${esc(used.toLowerCase())}”</span></li>`).join('')}</ul></div>` : '';
    const related = w.related.length ? `<div class="hx-dict-part"><h4>Related</h4><p>${w.related.map((r) => `<button type="button" class="hx-word-chip hx-word-chip--btn" data-corn="word-chip" data-word-pick="${esc(r)}">${esc(glossary.byId.get(r).name)}</button>`).join(' ')}</p></div>` : '';
    return `<li class="hx-dict-entry is-picked" data-word="${esc(w.id)}">${head}${meaning}${avoid}${tagged}${warn}${related}</li>`;
  };
  return [...groups].map(([title, words]) => `<section class="hx-dict-group" data-corn="section">${title ? `<h3 class="hx-dict-area">${esc(title)}</h3>` : ''}<ul class="hx-dict-words">${words.map(wordHtml).join('')}</ul></section>`).join('');
}

/**
 * What "Start a thread about this word" fills the New idea form with (spec 0013 D5): the title `The word bill on bills`, and the node's mention with
 * the word to use in the text. Plain text: the form's fields take it as `.value`.
 */
export function threadDraft(node, word, used) {
  const name = node.label || node.id;
  const title = used ? `The word ${used.toLowerCase()} on ${name}` : `The word ${word.name} on ${name}`;
  const text = used
    ? `${name} says “${used.toLowerCase()}”, a word the glossary says to avoid; this project says ${word.name}: ${word.meaning}`
    : `${name} carries the word ${word.name}: ${word.meaning}`;
  return { title: title.slice(0, 256), text };
}

/**
 * The node panel's Words section (spec 0013 D5): each word the node carries with its meaning, each word to avoid its name uses with the word to use
 * instead, and, for a word to avoid, Start a thread about this word when threads are on and a maintainer is signed in (`thread`). Each word picks it.
 * @returns {string} markup, '' when the node has no words and uses none to avoid
 */
export function wordsSectionHtml(node, glossary, index, { thread = false } = {}) {
  if (!glossary || !node) return '';
  const carried = wordsOfNode(node, glossary).map((id) => glossary.byId.get(id));
  const avoid = index.avoidOf.get(node.id) || [];
  if (!carried.length && !avoid.length) return '';
  const pickBtn = (w, cls = '') => `<button type="button" class="hx-word-chip hx-word-chip--btn${cls}" data-corn="word-chip" data-word-pick="${esc(w.id)}" aria-label="Pick the word ${esc(w.name)} on the map">${esc(w.name)}</button>`;
  const rows = carried.map((w) => `<li class="hx-word-row" data-word="${esc(w.id)}">${pickBtn(w)}<p class="hx-word-meaning">${esc(w.meaning)}</p></li>`);
  for (const a of avoid) {
    const w = glossary.byId.get(a.word);
    const where = w.area ? ` (${esc(w.area)})` : '';
    const start = thread ? `<button type="button" data-corn-kind="quiet" class="hx-btn hx-btn--quiet hx-textact" data-word-thread="${esc(w.id)}" data-word-used="${esc(a.used)}" aria-label="Start a thread about this word: opens the New idea form, filled in, about the word ${esc(a.used.toLowerCase())} on ${esc(node.label || node.id)}">Start a thread about this word</button>` : '';
    rows.push(`<li class="hx-word-row hx-word-row--avoid" data-word="${esc(w.id)}"><p class="hx-word-warn"><span aria-hidden="true">⚠</span> “${esc(a.used.toLowerCase())}” is a word to avoid here</p><p>This project says ${pickBtn(w)}:</p><p class="hx-word-meaning">${esc(w.meaning)}</p><p class="hx-faint">The glossary${where} lists ${esc(a.used.toLowerCase())} under Avoid.</p>${start}</li>`);
  }
  return sectionHtml({ key: 'words', title: 'Words', count: carried.length + avoid.length, note: avoid.length ? `${avoid.length} to avoid` : '', open: avoid.length > 0, body: `<ul class="hx-word-rows">${rows.join('')}</ul>` });
}
