/**
 * @vitest-environment node
 *
 * The project's words as the page takes them (spec 0013 step 2, core/words.js): the glossary from /cornfield/config.json checked before anything draws
 * it, a node's words and the words to avoid its name uses, and `?words=` read against the glossary.
 */
import { describe, it, expect } from 'vitest';
import { MAX_PICKED, avoidedBy, clientGlossary, holds, nameTokens, wordId, wordsOfNode, wordsParam } from '../../core/words.js';
import * as glossary from '../../core/glossary.js';

const WORDS = [
  { id: 'invoice', name: 'Invoice', meaning: 'A request for payment.', avoid: ['Bill', 'payment request'], area: 'Billing', section: null, related: ['order', 'nope'], file: 'GLOSSARY.md' },
  { id: 'order', name: 'Order', meaning: 'What a customer bought.', avoid: [], area: 'Shop', section: 'Orders', related: ['invoice'], file: 'GLOSSARY.md' },
  { id: 'order-line', name: 'Order line', meaning: 'One thing in an order.', avoid: ['Item'], area: 'Shop', section: 'Orders', related: [], file: 'GLOSSARY.md' },
];

describe('the helpers glossary.js and the page share', () => {
  it('are one copy: core/glossary.js hands on core/words.js\'s', () => {
    expect(glossary.wordId).toBe(wordId);
    expect(glossary.nameTokens).toBe(nameTokens);
  });
  it('match a plural to its word, across a run of tokens', () => {
    expect(holds(nameTokens('invoice_lines'), nameTokens('Invoice line'))).toBe(true);
    expect(holds(nameTokens('OrderLines'), nameTokens('order line'))).toBe(true);
    expect(holds(nameTokens('lines'), nameTokens('order line'))).toBe(false);
  });
});

describe('clientGlossary', () => {
  it('takes the words, with the related words only the ones it holds', () => {
    const g = clientGlossary(WORDS);
    expect(g.list.map((w) => w.id)).toEqual(['invoice', 'order', 'order-line']);
    expect(g.byId.get('invoice').related).toEqual(['order']);
    expect(g.byId.get('order-line').tokens).toEqual(['order', 'line']);
  });
  it('reads a meaning without the glossary\'s bold', () => {
    expect(clientGlossary([{ id: 'order', name: 'Order', meaning: 'Paid for at the **Cart**\'s checkout, by a **Customer**.' }]).list[0].meaning).toBe('Paid for at the Cart\'s checkout, by a Customer.');
  });
  it('is no glossary for nothing, or for anything that is not a list of words', () => {
    for (const raw of [null, undefined, [], {}, 'GLOSSARY.md', [null, 7, { id: 'x' }]]) expect(clientGlossary(raw)).toBe(null);
  });
  it('drops a word with a bad id or a repeated one, and cuts long text', () => {
    const g = clientGlossary([
      { id: 'ok', name: 'Ok', meaning: 'x'.repeat(5000), avoid: ['a'.repeat(200)] },
      { id: 'ok', name: 'Again', meaning: '' },
      { id: '<script>', name: 'Bad', meaning: '' },
      { id: '-dash', name: 'Bad', meaning: '' },
    ]);
    expect(g.list.map((w) => w.id)).toEqual(['ok']);
    expect(g.list[0].meaning).toHaveLength(600);
    expect(g.list[0].avoid[0]).toHaveLength(80);
  });
});

describe('clientGlossary and a word\'s fields', () => {
  it('passes fields through, the bold read plain, and cuts them to size', () => {
    const g = clientGlossary([{
      id: 'goal', name: 'Goal', meaning: 'An outcome.',
      fields: [
        { label: 'Name it', text: 'a finishing verb, smaller than a **Vision**.' },
        { label: 'L'.repeat(100), text: 't'.repeat(1000) },
        { label: '', text: 'no label' }, { label: 'No text', text: '  ' }, null, 'x', { label: 7, text: 'n' },
        ...Array.from({ length: 12 }, (_, i) => ({ label: `F${i}`, text: 'x' })),
      ],
    }]);
    const { fields } = g.list[0];
    expect(fields[0]).toEqual({ label: 'Name it', text: 'a finishing verb, smaller than a Vision.' });
    expect(fields[1].label).toHaveLength(40);
    expect(fields[1].text).toHaveLength(300);
    expect(fields).toHaveLength(8);
    expect(fields.slice(2).map((f) => f.label)).toEqual(['F0', 'F1', 'F2', 'F3', 'F4', 'F5']);
  });
  it('is no fields when there are none, or they are not a list', () => {
    expect(clientGlossary([{ id: 'a', name: 'A', meaning: 'm' }]).list[0].fields).toEqual([]);
    expect(clientGlossary([{ id: 'a', name: 'A', meaning: 'm', fields: 'Name it: x' }]).list[0].fields).toEqual([]);
  });
});

describe('a node and the words', () => {
  const g = clientGlossary(WORDS);
  it('carries only the words the glossary holds, each once', () => {
    expect(wordsOfNode({ id: 'invoices', words: ['invoice', 'ordr', 'invoice', 7] }, g)).toEqual(['invoice']);
    expect(wordsOfNode({ id: 'x' }, g)).toEqual([]);
  });
  it('says which word to avoid its name uses, by its label or its id', () => {
    expect(avoidedBy({ id: 'bills', label: 'bills' }, g)).toEqual([{ word: 'invoice', used: 'Bill' }]);
    expect(avoidedBy({ id: 'tbl-x', label: 'PaymentRequests' }, g)).toEqual([{ word: 'invoice', used: 'payment request' }]);
    expect(avoidedBy({ id: 'line-items', label: 'line items' }, g)).toEqual([{ word: 'order-line', used: 'Item' }]);
    expect(avoidedBy({ id: 'invoices', label: 'invoices' }, g)).toEqual([]);
  });
});

describe('?words=', () => {
  const g = clientGlossary(WORDS);
  it('keeps the words the glossary holds, in order, once, and drops the rest', () => {
    expect(wordsParam('invoice,nope, Order line ,invoice', g)).toEqual(['invoice', 'order-line']);
    expect(wordsParam(['order', 7, 'invoice'], g)).toEqual(['order', 'invoice']);
    expect(wordsParam('', g)).toEqual([]);
    expect(wordsParam('invoice', null)).toEqual([]);
  });
  it('picks at most a handful', () => {
    const many = clientGlossary(Array.from({ length: 30 }, (_, i) => ({ id: `w${i}`, name: `W${i}`, meaning: 'm' })));
    expect(wordsParam(many.list.map((w) => w.id).join(','), many)).toHaveLength(MAX_PICKED);
  });
});
