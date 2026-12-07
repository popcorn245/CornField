/**
 * @module explorer/pieces/dictionary
 *
 * The dictionary as a piece (spec 0013 D4): the project's words by area and section, each with its meaning; a picked word also with the words to avoid, the
 * nodes tagged with it (each selects its node) and the related words. A field finds a word by its name, its meaning or a word to avoid. Opened from the
 * Layers menu's Words row (Dictionary), the bar a pick puts on the map, or a host (`words:dictionary`); it sits over the left of the map, where the Work
 * list sits in the Work view. It has two shelves (tabs at its top): This project, the glossary's words, and AI coding (D6), cornfield's own words with
 * where you meet them, which only explain. Without a glossary it opens on AI coding alone (the menu at the top right opens it then).
 *
 *   mount(root, inst, options) -> { update, destroy, elements, open, close }
 *
 * The piece makes its own markup (`markup()`) and puts it in `root`, or before the node `options.slots.sheet`. It draws itself again on `words:changed`
 * (the glossary, the map or the pick changed, or it was opened or closed: words.js keeps whether it is open and hears `words:dictionary`). Escape inside it closes it,
 * and the focus goes back to the map. `destroy()` takes back every listener and removes the elements.
 *
 * Hooks: `dictionary` (the sheet), `tab` (a shelf), `dictionary-find` (Find a word), `notice` (the words to avoid on the map), `section` (an area), `row` (a word), `text-link`
 * (a node or a word named in a sentence). Strings: `dictionary`, `findWord`.
 *
 * @param {ParentNode} root where the dictionary goes when `options.slots` names no place
 * @param {ReturnType<typeof import('../instance.js').createInstance>} inst
 * @param {{ slots?: { sheet?: Node } }} [options]
 */

import { announce } from '../engine/keyboard.js';
import { selectNode } from '../engine/selection.js';
import { scopeOf, place, addParts } from '../engine/piece.js';
import { wordsOf } from '../words.js';
import { aiShelfHtml, avoidNotice, shelfHtml, shelvesHtml } from '../words-shelf-model.js';

/** The markup of the piece: the sheet (its one place is `sheet`) */
export const markup = () => ({
  sheet: `<aside id="words-dictionary" class="hx-dict glass" data-corn="dictionary" hidden aria-labelledby="words-dictionary-title">
  <div class="hx-dict-head">
    <h2 id="words-dictionary-title" class="hx-dict-title" data-corn-string="dictionary">Dictionary</h2>
    <button type="button" class="hx-btn hx-btn--quiet" data-corn-kind="icon" data-dict-close aria-label="Close the dictionary" title="Close the dictionary">✕</button>
  </div>
  <div id="words-dictionary-shelves" class="hx-dict-shelves" role="group" aria-label="Shelves"></div>
  <label class="hx-dict-find"><span class="hx-sr-only" data-corn-string="findWord">Find a word</span><input type="search" id="words-dictionary-find" data-corn="dictionary-find" autocomplete="off" placeholder="Find a word" data-corn-string-placeholder="findWord" /></label>
  <div id="words-dictionary-notice"></div>
  <div id="words-dictionary-shelf" class="hx-dict-shelf" aria-live="off"></div>
</aside>`,
});

/** Mounts the dictionary; see the top of this file */
export function mount(root, inst, options = {}) {
  const { state } = inst;
  const scope = scopeOf(inst);
  const made = place(inst, root, markup().sheet, options.slots, 'sheet');
  const sheet = made.find((el) => el.id === 'words-dictionary') || made[0];
  const find = (id) => sheet.querySelector(`[id="${id}"]`);
  const field = find('words-dictionary-find');
  scope.keepParts(...made);
  let shown = false;
  let painted = '';
  /** The shelf chosen: This project unless AI coding was picked, and AI coding when there is no glossary */
  let chosen = 'project';
  const shelfOf = (glossary) => (glossary && chosen === 'project' ? 'project' : 'ai');

  const labelOf = (id) => { const n = state.nodes.find((x) => x.id === id); return n ? n.label || n.id : id; };

  function paint() {
    const { glossary, index, picked, open } = wordsOf(inst);
    const want = !!open;
    if (want !== shown) {
      shown = want;
      sheet.hidden = !want;
      if (want) scope.timeout(() => field.focus(), 0);
    }
    if (!want) return;
    const query = field.value;
    const shelf = shelfOf(glossary);
    const key = `${shelf}|${picked.join(',')}|${query}|${state.nodes.length}|${glossary ? glossary.list.length : 0}`;
    if (key === painted) return;
    painted = key;
    const tabs = find('words-dictionary-shelves');
    const heldTab = tabs.contains(inst.active());
    tabs.innerHTML = shelvesHtml(glossary, shelf);
    if (heldTab) tabs.querySelector('[aria-pressed="true"]').focus();
    const notice = find('words-dictionary-notice');
    notice.innerHTML = shelf === 'project' ? avoidNotice(index, glossary, labelOf) : '';
    const box = find('words-dictionary-shelf');
    const active = inst.active();
    const held = active && box.contains(active) ? active.dataset.wordPick || (active.dataset.wordNode ? `node:${active.dataset.wordNode}` : '') : '';
    box.innerHTML = shelf === 'project' ? shelfHtml(glossary, index, { query, picked, labelOf }) : aiShelfHtml({ query });
    addParts(sheet);
    if (held) {
      const again = [...box.querySelectorAll('[data-word-pick], [data-word-node]')].find((x) => (x.dataset.wordPick || `node:${x.dataset.wordNode}`) === held);
      if (again) again.focus();
    }
  }

  function close() {
    inst.emit('words:dictionary', false);
    if (state.canvas) state.canvas.focus();
    announce(inst, 'Dictionary closed');
  }

  scope.on('words:changed', () => { painted = ''; paint(); });
  scope.on('layers', () => paint());
  scope.listen(field, 'input', () => {
    paint();
    const n = sheet.querySelectorAll('.hx-dict-entry').length;
    announce(inst, field.value ? `${n} ${n === 1 ? 'word' : 'words'} found` : `${n} words`);
  });
  scope.listen(sheet, 'click', (e) => {
    if (e.target.closest('[data-dict-close]')) { close(); return; }
    const tab = e.target.closest('[data-dict-shelf]');
    if (tab) { chosen = tab.dataset.dictShelf; paint(); announce(inst, `${tab.textContent.replace(' · ', ': ')} words`); return; }
    const pick = e.target.closest('[data-word-pick]');
    if (pick) { inst.emit('words:pick', pick.dataset.wordPick); return; }
    const node = e.target.closest('[data-word-node]');
    if (node) {
      const n = state.nodes.find((x) => x.id === node.dataset.wordNode);
      if (n) selectNode(inst, n, { frame: true, source: 'link' });
    }
  });
  scope.listen(sheet, 'keydown', (e) => {
    if (e.key !== 'Escape' || e.defaultPrevented) return;
    if (e.target === field && field.value) { field.value = ''; paint(); e.preventDefault(); return; } // the field's own Escape first: it empties it
    e.preventDefault();
    close();
  });
  paint();

  return {
    update() { painted = ''; paint(); },
    destroy() { scope.destroy(); for (const el of made) el.remove(); },
    elements: made,
    open: () => inst.emit('words:dictionary', true),
    close,
  };
}
