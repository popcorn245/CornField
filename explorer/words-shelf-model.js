/**
 * @module explorer/words-shelf-model
 *
 * What the dictionary draws (spec 0013 D4, D6): the project's words and the AI coding shelf, as markup. Pure, and everything the glossary or the map holds goes in escaped.
 *
 *   avoidNotice(index, glossary)      the dictionary's head: `1 node uses a word to avoid.` and a line per node
 *   shelfHtml(glossary, index, ctx)   the dictionary's This project shelf: the words by area and section
 *   aiShelfHtml({ query })            the dictionary's AI coding shelf (D6): cornfield's own words by section, each with where you meet it
 *   shelvesHtml(glossary, shelf)      the dictionary's shelf tabs: This project · N (with a glossary) and AI coding · 10
 */

import { escapeHtml as esc } from '../core/text.js';
import { fieldsHtml, findWords, plural } from './words-model.js';
import { AI_SECTIONS, AI_WORDS, findAiWords } from '../core/ai-words.js';

/** The dictionary lists at most this many nodes under a word before "and N more" */
export const TAGGED_CAP = 12;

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
    const meaning = (w.meaning ? `<p class="hx-dict-meaning">${esc(w.meaning)}</p>` : '') + fieldsHtml(w, 'hx-dict-field');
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
 * The dictionary's shelf tabs (spec 0013 D4, D6): This project (only with a glossary) and AI coding, the one showing pressed.
 * @param {ReturnType<typeof import('../core/words.js').clientGlossary>} glossary
 * @param {'project' | 'ai'} shelf
 */
export function shelvesHtml(glossary, shelf) {
  const tab = (key, label) => `<button type="button" class="hx-dict-shelf-tab" data-corn="tab" data-dict-shelf="${key}" aria-pressed="${shelf === key}">${esc(label)}</button>`;
  return (glossary ? tab('project', `This project · ${glossary.list.length}`) : '') + tab('ai', `AI coding · ${AI_WORDS.length}`);
}

/**
 * The dictionary's AI coding shelf (spec 0013 D6): the words found, by section in the shelf's order (a query lists them flat), each with its meaning
 * and where you meet it in cornfield. These words explain; nothing here picks or tags a node.
 * @param {{ query?: string }} [ctx]
 */
export function aiShelfHtml({ query = '' } = {}) {
  const found = findAiWords(query);
  const lead = '<p class="hx-faint hx-dict-lead">These words explain cornfield; they never tag nodes.</p>';
  if (!found.length) return `${lead}<p class="hx-faint" data-corn="empty">No word matches “${esc(query)}”.</p>`;
  const entry = (w) => `<li class="hx-dict-entry" data-ai-word="${esc(w.id)}" data-corn="row"><p class="hx-dict-name">${esc(w.name)}</p><p class="hx-dict-meaning">${esc(w.meaning)}</p><p class="hx-dict-where"><span class="hx-dict-where-k">Where you meet it</span> ${esc(w.where)}</p></li>`;
  const groups = query ? [['', found]] : AI_SECTIONS.map((sec) => [sec, found.filter((w) => w.section === sec)]).filter(([, l]) => l.length);
  return lead + groups.map(([title, words]) => `<section class="hx-dict-group" data-corn="section">${title ? `<h3 class="hx-dict-area">${esc(title)}</h3>` : ''}<ul class="hx-dict-words">${words.map(entry).join('')}</ul></section>`).join('');
}
