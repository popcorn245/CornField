/**
 * @module explorer/words-panel-model
 *
 * What the node panel says of a node's words (spec 0013 D5), as markup and plain text. Pure, and everything the glossary or the map holds goes in escaped.
 *
 *   wordsSectionHtml(node, glossary, index, { thread })   the node panel's Words section
 *   threadDraft(node, word, used)     what Start a thread about this word fills the New idea form with
 */

import { escapeHtml as esc } from '../core/text.js';
import { wordsOfNode } from '../core/words.js';
import { sectionHtml } from './panel-model.js';
import { fieldsHtml } from './words-model.js';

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
  const rows = carried.map((w) => `<li class="hx-word-row" data-word="${esc(w.id)}">${pickBtn(w)}<p class="hx-word-meaning">${esc(w.meaning)}</p>${fieldsHtml(w, 'hx-word-field')}</li>`);
  for (const a of avoid) {
    const w = glossary.byId.get(a.word);
    const where = w.area ? ` (${esc(w.area)})` : '';
    const start = thread ? `<button type="button" data-corn-kind="quiet" class="hx-btn hx-btn--quiet hx-textact" data-word-thread="${esc(w.id)}" data-word-used="${esc(a.used)}" aria-label="Start a thread about this word: opens the New idea form, filled in, about the word ${esc(a.used.toLowerCase())} on ${esc(node.label || node.id)}">Start a thread about this word</button>` : '';
    rows.push(`<li class="hx-word-row hx-word-row--avoid" data-word="${esc(w.id)}"><p class="hx-word-warn"><span aria-hidden="true">⚠</span> “${esc(a.used.toLowerCase())}” is a word to avoid here</p><p>This project says ${pickBtn(w)}:</p><p class="hx-word-meaning">${esc(w.meaning)}</p>${fieldsHtml(w, 'hx-word-field')}<p class="hx-faint">The glossary${where} lists ${esc(a.used.toLowerCase())} under Avoid.</p>${start}</li>`);
  }
  return sectionHtml({ key: 'words', title: 'Words', count: carried.length + avoid.length, note: avoid.length ? `${avoid.length} to avoid` : '', open: avoid.length > 0, body: `<ul class="hx-word-rows">${rows.join('')}</ul>` });
}
