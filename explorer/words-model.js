/**
 * @module explorer/words-model
 *
 * What the Words layer and the search say of the project's words (spec 0013 D3), as plain data and markup. Pure: it
 * reads the glossary (core/words.js `clientGlossary`) and the nodes, never the instance. Everything the glossary or the map holds goes into the
 * markup escaped.
 *
 *   WORDS_LAYER                       the key of the layer in the Layers menu and `state.activeLayers`
 *   wordIndex(glossary, nodes)        for each word: the nodes that carry it and the nodes whose name uses one of its words to avoid
 *   pickOf(ids, index)                what a pick lights: the words, the nodes tied to them, the ones tied for a word to avoid
 *   pickLine(pick, glossary)          the bar's words: `Invoice: 6 nodes tied, 1 says a word to avoid`
 *   wordsRowOf(glossary, index, color, { open })   the Layers menu's row under Overlays, with Dictionary on it
 *   chipsOf(node, glossary, index)    a node's chips on the map: its words, then the words to avoid its name uses (`⚠ bill`)
 *   fieldsHtml(word, cls)             a word's labelled lines under its meaning: `Name it: a finishing verb and the thing`
 *   findWords(glossary, query)        a word by its name, its meaning, a labelled line or a word to avoid, the name's matches first
 *
 * What only the dictionary draws is in words-shelf-model.js, and what only the node panel draws in words-panel-model.js, so a map alone (corn-map)
 * carries neither.
 */

import { escapeHtml as esc } from '../core/text.js';
import { avoidedBy, wordsOfNode } from '../core/words.js';

export const WORDS_LAYER = 'words';
/** `1 node`, `2 nodes` */
export const plural = (n, one, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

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
 * A word's labelled lines (`_Name it_: …`) as markup, each `Label: text` under the meaning; '' when it has none. Escaped.
 * @param {{ fields?: { label: string, text: string }[] }} word
 * @param {string} cls the class of each line, as the meaning beside it is styled (`hx-dict-field`, `hx-word-field`)
 */
export function fieldsHtml(word, cls) {
  return (word.fields || []).map((f) => `<p class="${cls}"><span class="${cls}-k">${esc(f.label)}:</span> ${esc(f.text)}</p>`).join('');
}

/** A word by its name, its meaning, one of its labelled lines or one of its words to avoid: the name's matches first, then the rest, each in the glossary's order */
export function findWords(glossary, query) {
  if (!glossary) return [];
  const q = String(query || '').trim().toLowerCase();
  if (!q) return glossary.list.slice();
  const name = [];
  const rest = [];
  for (const w of glossary.list) {
    if (w.name.toLowerCase().includes(q) || w.id.includes(q)) name.push(w);
    else if (w.meaning.toLowerCase().includes(q) || (w.fields || []).some((f) => f.text.toLowerCase().includes(q)) || w.avoid.some((a) => a.toLowerCase().includes(q))) rest.push(w);
  }
  return [...name, ...rest];
}

