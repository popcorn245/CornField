/**
 * @module explorer/terms
 *
 * The dotted words (spec 0013 D6): where the page uses a word of the AI coding shelf (core/ai-words.js), the word is marked `data-corn-term="<id>"`
 * and drawn with a dotted underline. Hovering it, or focusing it (or the control it sits in, such as the Work view's button), shows its meaning in a
 * tooltip under it; Escape hides the tooltip, and so do leaving it and moving the focus on. The tooltip stays while the pointer is over it, so its
 * words can be read and selected (WCAG 1.4.13).
 *
 *   initTerms(inst) -> stop    once per instance, by the page (page.js): one tooltip for every dotted word under the instance's root
 *   termOf(el)                 the dotted word an element is, or holds, or undefined
 *
 * The tooltip (`data-corn="term-tip"`, role tooltip) says the word, its meaning, and the control's own title when it has one: while it shows, that title
 * is held back, so the browser's own tooltip does not draw over it. While the focus is on the word's control, the control is described by the tooltip
 * (`aria-describedby`), so a screen reader says the meaning too.
 */

import { aiWord } from '../core/ai-words.js';

const TIP_ID = 'corn-term-tip';

/** Whether the focus came by the keyboard: a click focuses its button too, and the tooltip would then sit there until the focus moves on */
const byKeys = (el) => { try { return el.matches(':focus-visible'); } catch { return true; } };

/** The dotted word an element is, or holds (a control around the word), with its word of the shelf; undefined for any other element */
export function termOf(el) {
  if (!el || !el.closest) return undefined;
  const at = el.closest('[data-corn-term]') || (el.querySelector ? el.querySelector('[data-corn-term]') : null);
  const word = at && aiWord(at.dataset.cornTerm);
  return word ? { at, word } : undefined;
}

/**
 * Shows the meaning of every dotted word under the instance's root, on hover and on focus.
 * @param {ReturnType<typeof import('./instance.js').createInstance>} inst
 * @returns {() => void} how to stop: the listeners and the tooltip go
 */
export function initTerms(inst) {
  const root = inst.root;
  const doc = inst.doc;
  if (!root || !doc || !root.addEventListener) return () => {};
  let tip = null;
  /** What shows now: the word's element, the control described (focus), the title held back */
  let shown = null;

  const make = () => {
    if (tip && tip.isConnected) return tip;
    tip = doc.createElement('div');
    tip.id = TIP_ID;
    tip.className = 'hx-term-tip glass';
    tip.setAttribute('role', 'tooltip');
    tip.dataset.corn = 'term-tip';
    tip.hidden = true;
    tip.addEventListener('pointerleave', (e) => { if (shown && !shown.focus && !(e.relatedTarget && shown.at.contains(e.relatedTarget))) hide(); });
    (doc.body || root).append(tip);
    return tip;
  };

  function hide() {
    if (!shown) return;
    if (shown.titled) shown.titled.setAttribute('title', shown.title);
    if (shown.focus) {
      const ids = (shown.focus.getAttribute('aria-describedby') || '').split(/\s+/).filter((x) => x && x !== TIP_ID);
      if (ids.length) shown.focus.setAttribute('aria-describedby', ids.join(' ')); else shown.focus.removeAttribute('aria-describedby');
    }
    shown = null;
    if (tip) tip.hidden = true;
  }

  function show(found, focus = null) {
    if (shown && shown.at === found.at && shown.focus === focus) return;
    hide();
    const el = make();
    const titled = found.at.closest('[title]');
    const title = titled ? titled.getAttribute('title') : '';
    if (titled) titled.removeAttribute('title'); // the browser's own tooltip would draw over this one
    shown = { at: found.at, focus, titled, title };
    el.replaceChildren();
    const name = doc.createElement('strong');
    name.className = 'hx-term-tip-name';
    name.textContent = found.word.name;
    const meaning = doc.createElement('span');
    meaning.className = 'hx-term-tip-meaning';
    meaning.textContent = ` ${found.word.meaning}`;
    el.append(name, meaning);
    if (title && title.trim()) {
      const more = doc.createElement('span');
      more.className = 'hx-term-tip-more';
      more.textContent = title;
      el.append(more);
    }
    el.hidden = false;
    if (focus) focus.setAttribute('aria-describedby', [...(focus.getAttribute('aria-describedby') || '').split(/\s+/).filter((x) => x && x !== TIP_ID), TIP_ID].join(' '));
    place(el, found.at);
  }

  /** Under the word (over it when there is no room below), kept inside the box it is placed in: positioned in that box, never from the window */
  function place(el, at) {
    const parent = el.offsetParent || el.parentElement;
    const base = parent ? parent.getBoundingClientRect() : { left: 0, top: 0, width: 0, height: 0 };
    const r = at.getBoundingClientRect();
    const box = el.getBoundingClientRect();
    const x = r.left - base.left;
    const below = r.bottom - base.top + 6;
    const left = base.width ? Math.max(8, Math.min(x, base.width - box.width - 8)) : x;
    const top = base.height && below + box.height > base.height - 8 ? Math.max(8, r.top - base.top - box.height - 6) : below;
    el.style.left = `${Math.round(left)}px`;
    el.style.top = `${Math.round(top)}px`;
  }

  const offs = [
    inst.listen(root, 'pointerover', (e) => {
      const found = e.target && e.target.closest ? (e.target.closest('[data-corn-term]') ? termOf(e.target) : undefined) : undefined;
      if (found) show(found, shown && shown.focus && shown.at === found.at ? shown.focus : null);
    }),
    inst.listen(root, 'pointerout', (e) => {
      if (!shown || shown.focus) return;
      const to = e.relatedTarget;
      if (to && (shown.at.contains(to) || (tip && tip.contains(to)))) return;
      if (e.target && e.target.closest && e.target.closest('[data-corn-term]') === shown.at) hide();
    }),
    inst.listen(root, 'focusin', (e) => {
      const found = termOf(e.target);
      if (found && (e.target === found.at || e.target.contains(found.at)) && byKeys(e.target)) show(found, e.target);
      else if (shown) hide();
    }),
    inst.listen(root, 'focusout', (e) => { if (shown && shown.focus === e.target) hide(); }),
    inst.listen(root, 'keydown', (e) => { if (e.key === 'Escape' && shown) hide(); }),
    // A click on the word's control does what the control does; the tooltip goes, so it does not sit over what opens
    inst.listen(root, 'click', () => { if (shown && !shown.focus) hide(); }),
  ];
  return () => {
    offs.forEach((s) => s());
    hide();
    if (tip) { tip.remove(); tip = null; }
  };
}
