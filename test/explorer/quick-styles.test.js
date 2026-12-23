// @vitest-environment happy-dom
/** The quick computed styles the axe tests read (quick-styles.js) are the ones happy-dom gives, on the explorer's own page and stylesheets. */
import { describe, it, expect } from 'vitest';
import { explorerPage } from '../helpers.js';
import { explorerCss } from './stylesheets.js';
import { endsIn, withQuickStyles } from './quick-styles.js';

const page = explorerPage({ pieces: ['map'] });
const body = /<body>([\s\S]*)<\/body>/.exec(page)[1].replace(/<script[\s\S]*?<\/script>/g, '');
const css = explorerCss(['tokens.css', 'explorer.css', 'house.css'], { asMedia: true });

describe('what a selector ends in', () => {
  it.each([
    ['.a .b', ['.b']],
    ['main > #top:hover', ['#top']],
    ['button', ['button']],
    ['linearGradient', ['lineargradient']],
    ['a.link, .x ~ li:not(.on, .off)', ['.link', 'li']],
    ['.menu [aria-label="a, b"].item', ['.item']],
  ])('%s', (selector, keys) => expect(endsIn(selector)).toEqual(keys));

  it.each(['*', '.a > *', ':is(.a, .b)', '.a, :focus-visible', ':root[data-theme="light"]', ':host(.a)', '.a\\:b', '[hidden]'])('is not told for %s', (selector) => expect(endsIn(selector)).toBeNull());
});

describe('quick computed styles', () => {
  const read = (els) => els.map((el) => {
    const s = getComputedStyle(el);
    return Array.from({ length: s.length }, (_, i) => `${s[i]}: ${s.getPropertyValue(s[i])}`).sort();
  });

  it.each(['dark', 'light'])('are the same as happy-dom works out, in the %s theme', async (theme) => {
    document.head.innerHTML = `<style>${css}</style>`;
    document.body.innerHTML = body;
    document.documentElement.dataset.theme = theme;
    const els = [document.documentElement, document.body, ...[...document.body.querySelectorAll('*')].filter((_, i) => i % 9 === 0)];
    const quick = await withQuickStyles(() => read(els));
    document.body.append(document.createElement('i')); // a change to the page: happy-dom forgets what it worked out
    const slow = read(els);
    expect(els.length).toBeGreaterThan(20);
    expect(slow.some((s) => s.length > 10)).toBe(true);
    expect(quick).toEqual(slow);
  });

  it('are not kept after the audit', async () => {
    document.head.innerHTML = '<style>.on { display: none; }</style>';
    document.body.innerHTML = '<p>text</p>';
    const p = document.querySelector('p');
    expect(await withQuickStyles(() => getComputedStyle(p).display)).toBe('block');
    p.className = 'on';
    expect(getComputedStyle(p).display).toBe('none');
    expect(await withQuickStyles(() => getComputedStyle(p).display)).toBe('none');
  });
});
