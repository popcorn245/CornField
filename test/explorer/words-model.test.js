/**
 * @vitest-environment node
 *
 * What the Words layer, the dictionary and the node panel say (spec 0013 D3, D4, D5; explorer/words-model.js): which nodes a word ties, the bar's words,
 * a node's chips, the Layers row, the dictionary's shelf and head, the panel's Words section and the thread it starts. Everything from the glossary or
 * the map is escaped.
 */
import { describe, it, expect } from 'vitest';
import { clientGlossary } from '../../core/words.js';
import { WORDS_LAYER, chipsOf, findWords, pickLine, pickOf, wordIndex, wordsRowOf } from '../../explorer/words-model.js';
import { avoidNotice, shelfHtml } from '../../explorer/words-shelf-model.js';
import { threadDraft, wordsSectionHtml } from '../../explorer/words-panel-model.js';
import { resultsHtml } from '../../explorer/pieces/search.js';

const G = clientGlossary([
  { id: 'invoice', name: 'Invoice', meaning: 'A request for payment sent to a customer.', avoid: ['bill', 'statement'], area: 'Billing', section: null, related: ['payment'] },
  { id: 'payment', name: 'Payment', meaning: 'Money a customer has paid against an invoice.', avoid: [], area: 'Billing', section: null, related: ['invoice'] },
  { id: 'order', name: 'Order', meaning: 'What a customer bought <b>once</b>.', avoid: ['purchase'], area: 'Shop', section: 'Orders', related: [] },
]);
const NODES = [
  { id: 'invoices', label: 'invoices', words: ['invoice'] },
  { id: 'invoice_lines', label: 'invoice_lines', words: ['invoice'] },
  { id: 'payments', label: 'payments', words: ['payment'] },
  { id: 'bills', label: 'bills' },
  { id: 'orders', label: 'orders', words: ['order', 'nope'] },
];
const index = wordIndex(G, NODES);

describe('the index and a pick', () => {
  it('lists the nodes that carry each word, and those named with a word to avoid', () => {
    expect(index.byWord.get('invoice').tagged).toEqual(['invoices', 'invoice_lines']);
    expect([...index.byWord.get('invoice').avoided]).toEqual([['bills', 'bill']]);
    expect(index.avoiding).toBe(1);
  });
  it('ties a picked word to its nodes, and in the warning colour to a node named with a word to avoid', () => {
    const pick = pickOf(['invoice'], index);
    expect([...pick.nodes]).toEqual(['invoices', 'invoice_lines']);
    expect([...pick.avoid]).toEqual(['bills']);
    expect(pick.ties).toEqual([{ word: 'invoice', node: 'invoices', avoid: false }, { word: 'invoice', node: 'invoice_lines', avoid: false }, { word: 'invoice', node: 'bills', avoid: true }]);
    expect(pickLine(pick, G)).toBe('Invoice: 3 nodes tied, 1 says a word to avoid');
    expect(pickLine(pickOf(['invoice', 'payment'], index), G)).toBe('Invoice, Payment: 4 nodes tied, 1 says a word to avoid');
    expect(pickLine(pickOf(['payment'], index), G)).toBe('Payment: 1 node tied');
    expect(pickOf(['nope'], index)).toBe(null);
  });
});

describe('the map', () => {
  it('puts a node\'s words, then the word to avoid it uses, as chips', () => {
    expect(chipsOf(NODES[0], G, index)).toEqual([{ word: 'invoice', text: 'invoice', avoid: false }]);
    expect(chipsOf(NODES[3], G, index)).toEqual([{ word: 'invoice', text: 'bill', avoid: true }]);
    expect(chipsOf(NODES[4], G, index)).toEqual([{ word: 'order', text: 'order', avoid: false }]); // a word the glossary does not hold is never drawn
  });
  it('has a Layers row under Overlays with Dictionary on it', () => {
    const row = wordsRowOf(G, index, '#5eead4', { open: true });
    expect(row).toMatchObject({ key: WORDS_LAYER, label: 'Words', overlay: true, countText: '3 words, 1 ⚠' });
    expect(row.action).toMatchObject({ name: 'words-dictionary', label: 'Dictionary', pressed: true });
  });
});

describe('the dictionary', () => {
  it('finds a word by its name first, then by its meaning or a word to avoid', () => {
    expect(findWords(G, 'pay').map((w) => w.id)).toEqual(['payment', 'invoice']);
    expect(findWords(G, 'purchase').map((w) => w.id)).toEqual(['order']);
    expect(findWords(G, '').map((w) => w.id)).toEqual(['invoice', 'payment', 'order']);
  });
  it('groups the words by area and section, and opens the picked one', () => {
    const html = shelfHtml(G, index, { picked: ['invoice'], labelOf: (id) => `<${id}>` });
    expect([...html.matchAll(/hx-dict-area">([^<]+)</g)].map((m) => m[1])).toEqual(['Billing', 'Shop · Orders']);
    expect(html).toContain('data-word-pick="invoice" aria-pressed="true"');
    expect(html).toContain('data-word-node="invoices">&lt;invoices&gt;</button>');
    expect(html).toContain('data-word-node="bills">&lt;bills&gt;</button> <span class="hx-faint">“bill”</span>');
    expect(html).toContain('data-word-pick="payment">Payment</button>');
    expect(html).toContain('What a customer bought &lt;b&gt;once&lt;/b&gt;.');
    expect(html).not.toContain('<b>');
  });
  it('says what no word matches', () => {
    expect(shelfHtml(G, index, { query: '<x>' })).toContain('No word matches “&lt;x&gt;”.');
  });
  it('heads the dictionary with the nodes that use a word to avoid', () => {
    const html = avoidNotice(index, G);
    expect(html).toContain('1 node uses a word to avoid.');
    expect(html).toContain('says “bill”; this project says');
    expect(avoidNotice(wordIndex(G, NODES.slice(0, 1)), G)).toBe('');
  });
  it('lists the words a search finds, in a group of their own, before the nodes', () => {
    const html = resultsHtml({ searchCurrent: null }, { query: 'inv', total: 0, onMap: 0, groups: [], more: 0 }, 'list', [{ id: 'invoice', name: 'Invoice', count: 2 }]);
    expect(html).toContain('aria-label="Words, 1"');
    expect(html).toContain('data-search-word="invoice" tabindex="0"');
    expect(html).toContain('word · 2 nodes');
    expect(resultsHtml({ searchCurrent: null }, { query: 'zz', total: 0, onMap: 0, groups: [], more: 0 }, 'list', [])).toContain('hx-search-empty');
  });
});

describe('the node panel', () => {
  it('shows a node\'s words with their meanings, picked by a button', () => {
    const html = wordsSectionHtml(NODES[0], G, index);
    expect(html).toContain('data-sec="words"');
    expect(html).toContain('data-word-pick="invoice"');
    expect(html).toContain('A request for payment sent to a customer.');
    expect(html).not.toContain('data-word-thread');
  });
  it('says a word to avoid, the word to use, and offers a thread only when threads are on', () => {
    const html = wordsSectionHtml(NODES[3], G, index, { thread: true });
    expect(html).toContain('“bill” is a word to avoid here');
    expect(html).toContain('This project says <button');
    expect(html).toContain('The glossary (Billing) lists bill under Avoid.');
    expect(html).toContain('data-word-thread="invoice" data-word-used="bill"');
    expect(html).toContain('aria-expanded="true"'); // a word to avoid opens the section
    expect(wordsSectionHtml({ id: 'x', label: 'x' }, G, index)).toBe('');
  });
  it('fills the New idea form: the title names the word and the node, the text the word to use', () => {
    expect(threadDraft({ id: 'bills', label: 'bills' }, G.byId.get('invoice'), 'bill')).toEqual({
      title: 'The word bill on bills',
      text: 'bills says “bill”, a word the glossary says to avoid; this project says Invoice: A request for payment sent to a customer.',
    });
  });
});
