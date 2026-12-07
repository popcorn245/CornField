// @vitest-environment happy-dom
/**
 * The dotted words (spec 0013 D6, explorer/terms.js): a word of the AI coding shelf where the page uses it shows its meaning on hover and on focus,
 * the control's own title held back while it shows and given back after, the focused control described by the tooltip; Escape hides it.
 */
import { describe, it, expect, afterEach } from 'vitest';
// @ts-expect-error plain JS modules, no declarations
import { createInstance } from '../../explorer/instance.js';
// @ts-expect-error plain JS modules, no declarations
import { initTerms, termOf } from '../../explorer/terms.js';

let stop = () => {};
afterEach(() => { stop(); document.body.innerHTML = ''; });

function mount() {
  document.body.innerHTML = `<button type="button" id="work" title="Work: issues and pull requests"><span id="word" data-corn-term="work">Work</span></button>
    <span id="plain">Map</span><span id="odd" data-corn-term="nope">Odd</span>`;
  const inst = createInstance({ root: document });
  stop = initTerms(inst);
}
const over = (el) => el.dispatchEvent(new PointerEvent('pointerover', { bubbles: true }));
const out = (el, to = document.body) => el.dispatchEvent(new PointerEvent('pointerout', { bubbles: true, relatedTarget: to }));
const tip = () => document.getElementById('corn-term-tip');

describe('the dotted words', () => {
  it('know their word, and only the shelf\'s', () => {
    mount();
    expect(termOf(document.getElementById('work')).word.name).toBe('Work');
    expect(termOf(document.getElementById('plain'))).toBe(undefined);
    expect(termOf(document.getElementById('odd'))).toBe(undefined);
  });

  it('show the meaning on hover, with the control\'s title in place of the browser\'s own, and give the title back after', () => {
    mount();
    over(document.getElementById('word'));
    expect(tip().hidden).toBe(false);
    expect(tip().getAttribute('role')).toBe('tooltip');
    expect(tip().textContent).toContain('Work Threads, issues, pull requests');
    expect(tip().textContent).toContain('Work: issues and pull requests');
    expect(document.getElementById('work').hasAttribute('title')).toBe(false);
    out(document.getElementById('word'));
    expect(tip().hidden).toBe(true);
    expect(document.getElementById('work').getAttribute('title')).toBe('Work: issues and pull requests');
  });

  it('describe the focused control by the tooltip, and Escape hides it', () => {
    mount();
    const btn = document.getElementById('work');
    btn.focus();
    btn.dispatchEvent(new FocusEvent('focusin', { bubbles: true }));
    expect(tip().hidden).toBe(false);
    expect(btn.getAttribute('aria-describedby')).toBe('corn-term-tip');
    btn.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    expect(tip().hidden).toBe(true);
    expect(btn.hasAttribute('aria-describedby')).toBe(false);
  });

  it('take everything back when stopped', () => {
    mount();
    over(document.getElementById('word'));
    stop();
    stop = () => {};
    expect(tip()).toBe(null);
    expect(document.getElementById('work').getAttribute('title')).toBe('Work: issues and pull requests');
  });
});
