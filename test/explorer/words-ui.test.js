// @vitest-environment happy-dom
/**
 * The Words layer, picking words, the node panel's Words section and the dictionary (spec 0013 step 2), through the page's own markup: no glossary is
 * no row and nothing drawn; with one, a row under Overlays, off to start, with Dictionary on it; on, each node's words are chips under it and a word to
 * avoid is a chip in the warning colour; a picked word dims the rest, ties its nodes to a pill and puts a bar on the map; the panel says a node's words and
 * a word to avoid, and starts a thread about it; `?words=` asked before the glossary came is picked when it comes.
 */
import { describe, it, expect, beforeAll, beforeEach, afterEach } from 'vitest';
// @ts-expect-error plain JS modules, no declarations
import { state, pageInstance } from '../../explorer/state.js';
import * as render from '../../explorer/render.js';
// @ts-expect-error plain JS modules, no declarations
import { setMap } from '../../explorer/view.js';
// @ts-expect-error plain JS modules, no declarations
import { initKeyboard, resetKeyboardForTests } from '../../explorer/keyboard.js';
// @ts-expect-error plain JS modules, no declarations
import { initSheets } from '../../explorer/sheets.js';
// @ts-expect-error plain JS modules, no declarations
import { closeDrawer, selectNode } from '../../explorer/panels.js';
// @ts-expect-error plain JS modules, no declarations
import { setLayer, setProjectLayers } from '../../explorer/layers.js';
// @ts-expect-error plain JS modules, no declarations
import { layerRows } from '../../explorer/engine/layers.js';
// @ts-expect-error plain JS modules, no declarations
import { initWords, loadWordsLib, setWords, wantWords, wordsOf } from '../../explorer/words.js';
// @ts-expect-error plain JS modules, no declarations
import { ensurePagePieces } from '../../explorer/page-pieces.js';
import { explorerPage } from '../helpers.js';

const page = explorerPage({ pieces: ['map'] });
const body = /<body>([\s\S]*)<\/body>/.exec(page)[1].replace(/<script[\s\S]*?<\/script>/g, '');

const node = (id, type, extra = {}) => ({ id, type, x: 0, y: 0, r: 20, color: '#336699', label: id, degree: 1, ...extra });
const MAP = {
  nodes: [
    node('root', 'root'), node('api', 'app', { words: ['invoice', 'payment'] }),
    node('invoices', 'table', { words: ['invoice'] }), node('payments', 'table', { words: ['payment'] }), node('bills', 'table'),
    node('sessions', 'table'),
  ],
  edges: [{ from: 'root', to: 'api' }, { from: 'api', to: 'invoices' }, { from: 'api', to: 'payments' }, { from: 'api', to: 'bills' }, { from: 'api', to: 'sessions' }],
};
const WORDS = [
  { id: 'invoice', name: 'Invoice', meaning: 'A request for payment <i>sent</i> to a customer.', avoid: ['bill', 'statement'], area: 'Billing', section: null, related: ['payment'], file: 'GLOSSARY.md' },
  { id: 'payment', name: 'Payment', meaning: 'Money a customer has paid.', avoid: [], fields: [{ label: 'Name it', text: 'the past tense: <b>paid</b>, never owed.' }], area: 'Billing', section: null, related: ['invoice'], file: 'GLOSSARY.md' },
];

const $ = (id) => document.getElementById(id);
const q = (sel) => document.querySelector(sel);
const qa = (sel) => [...document.querySelectorAll(sel)];
const click = (el) => el.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }));
const settle = async () => { for (let i = 0; i < 6; i++) await new Promise((r) => setTimeout(r, 0)); };
const pick = (id) => state.nodes.find((n) => n.id === id);
const sceneNode = (id) => render.getScene().nodes.find((n) => n.id === id);
const inst = () => pageInstance();

let stops = [];
function mount({ words = WORDS, asked = null } = {}) {
  document.body.innerHTML = body;
  const ctx = new Proxy({}, { get: (_t, k) => (k === 'measureText' ? (t) => ({ width: t.length * 6 }) : () => {}), set: () => true });
  const canvas = $('graph-canvas');
  canvas.getContext = () => ctx;
  Object.defineProperty(canvas.parentElement, 'clientWidth', { value: 1000, configurable: true });
  Object.defineProperty(canvas.parentElement, 'clientHeight', { value: 700, configurable: true });
  Object.assign(state, { canvas, ctx, labelCanvas: null, proposal: null, view: 'orbit', selectedNode: null, isFreeform: false, scenario: null, searchQuery: '', historyPick: null, wordPick: null, forge: null });
  state.camera = { x: 500, y: 350, zoom: 1 };
  render.resize();
  setMap(MAP.nodes.map((n) => ({ ...n })), MAP.edges);
  resetKeyboardForTests();
  initKeyboard();
  initSheets();
  setProjectLayers(undefined);
  stops = [initWords(inst())];
  if (asked) wantWords(inst(), asked);
  setWords(inst(), words);
  ensurePagePieces(); // the dictionary where index.html keeps its place, as the page mounts it
  render.renderNow();
}

beforeAll(() => loadWordsLib()); // what a config with words loads first (words-lib.js), loaded once here so each test takes its words at once
beforeEach(() => { localStorage.clear(); });
afterEach(() => { stops.forEach((s) => s()); stops = []; setWords(inst(), null); closeDrawer(); document.body.innerHTML = ''; });

describe('the Words layer', () => {
  it('has no row and draws nothing without a glossary', () => {
    mount({ words: null });
    expect(layerRows(inst()).overlays.map((r) => r.key)).not.toContain('words');
    render.renderNow();
    expect(q('.hx-words')).toBe(null);
  });

  it('is a row under Overlays, off to start, with Dictionary on it', () => {
    mount();
    const row = layerRows(inst()).overlays.find((r) => r.key === 'words');
    expect(row).toMatchObject({ label: 'Words', countText: '2 words, 1 ⚠' });
    expect(state.activeLayers.words).toBe(false);
    expect(q('.hx-word-chips')).toBe(null);
  });

  it('turned on, puts each node\'s words under it, and a word to avoid in the warning colour', () => {
    mount();
    setLayer('words', true, { viewer: true });
    render.renderNow();
    const chips = (id) => qa(`.hx-word-chips[data-node="${id}"] .hx-word-chip`).map((c) => [c.textContent, c.classList.contains('hx-word-chip--avoid')]);
    expect(chips('api')).toEqual([['invoice', false], ['payment', false]]);
    expect(chips('bills')).toEqual([['⚠ bill', true]]);
    expect(chips('sessions')).toEqual([]);
    expect(q('.hx-words').getAttribute('aria-hidden')).toBe('true');
  });

  it('a picked word dims the rest, ties its nodes and the one that says a word to avoid to a pill, and the bar ends it', () => {
    mount();
    inst().emit('words:pick', 'invoice');
    render.renderNow();
    expect(sceneNode('invoices').alpha).toBe(1);
    expect(sceneNode('bills').alpha).toBe(1);
    expect(sceneNode('sessions').alpha).toBeLessThan(1);
    expect(qa('.hx-word-pill').map((p) => p.textContent)).toEqual(['Invoice']);
    expect(qa('.hx-word-tie')).toHaveLength(3);
    expect(qa('.hx-word-tie--avoid')).toHaveLength(1);
    expect(q('.hx-words-bar').textContent).toContain('Invoice: 3 nodes tied, 1 says a word to avoid');
    click(q('[data-words-unpick]'));
    render.renderNow();
    expect(state.wordPick).toBe(null);
    expect(sceneNode('sessions').alpha).toBe(1);
    expect(q('.hx-words-bar')).toBe(null);
    expect(q('.hx-word-pill')).toBe(null);
  });

  it('the same word picked again lets it go; a chip on the map picks its word', () => {
    mount();
    setLayer('words', true, { viewer: true });
    render.renderNow();
    click(q('.hx-word-chips[data-node="payments"] .hx-word-chip'));
    expect(wordsOf(inst()).picked).toEqual(['payment']);
    inst().emit('words:pick', 'payment');
    expect(wordsOf(inst()).picked).toEqual([]);
  });

  it('picks the words asked for before the glossary came, and ignores one it does not hold', () => {
    mount({ asked: 'payment,nope' });
    expect(wordsOf(inst()).picked).toEqual(['payment']);
    expect([...state.wordPick.nodes]).toEqual(['api', 'payments']);
  });
});

describe('the node panel', () => {
  it('shows a node\'s words with their meanings; a word picks it', async () => {
    mount();
    selectNode(pick('invoices'));
    await settle();
    const box = $('drawer-words');
    expect(box.querySelector('.hx-sec-name').textContent).toBe('Words');
    expect(box.textContent).toContain('A request for payment <i>sent</i> to a customer.');
    expect(box.querySelector('i')).toBe(null);
    click(box.querySelector('[data-word-pick="invoice"]'));
    expect(wordsOf(inst()).picked).toEqual(['invoice']);
  });

  it('shows a word\'s fields under its meaning', async () => {
    mount();
    selectNode(pick('payments'));
    await settle();
    const row = $('drawer-words').querySelector('.hx-word-row[data-word="payment"]');
    const field = row.querySelector('.hx-word-field');
    expect(field.textContent).toBe('Name it: the past tense: <b>paid</b>, never owed.');
    expect(field.querySelector('b')).toBe(null);
    expect(row.querySelector('.hx-word-meaning').textContent).toBe('Money a customer has paid.');
  });

  it('says a word to avoid and the word to use', async () => {
    mount();
    selectNode(pick('bills'));
    await settle();
    const box = $('drawer-words');
    expect(box.textContent).toContain('“bill” is a word to avoid here');
    expect(box.textContent).toContain('This project says Invoice');
    expect(box.querySelector('[data-word-thread]')).toBe(null); // no threads here: no thread to start
  });

  it('says nothing for a node with no words', async () => {
    mount();
    selectNode(pick('sessions'));
    await settle();
    expect($('drawer-words').innerHTML).toBe('');
  });
});

describe('the dictionary', () => {
  it('opens from the Layers row, turns the layer on, lists the words and picks one', async () => {
    mount();
    expect(q('[data-corn="dictionary"]').hidden).toBe(true);
    inst().emit('words:dictionary', true);
    await settle();
    const sheet = q('[data-corn="dictionary"]');
    expect(sheet.hidden).toBe(false);
    expect(sheet.textContent).toContain('This project · 2');
    expect(sheet.textContent).toContain('1 node uses a word to avoid.');
    click(sheet.querySelector('.hx-dict-word[data-word-pick="invoice"]'));
    expect(wordsOf(inst()).picked).toEqual(['invoice']);
    expect(sheet.querySelector('.hx-dict-word[data-word-pick="invoice"]').getAttribute('aria-pressed')).toBe('true');
    expect([...sheet.querySelectorAll('.hx-dict-entry.is-picked [data-word-node]')].map((b) => b.textContent)).toEqual(['api', 'invoices', 'bills']);
    click(sheet.querySelector('.hx-dict-entry.is-picked [data-word-node="invoices"]'));
    expect(state.selectedNode && state.selectedNode.id).toBe('invoices');
  });

  it('shows each word\'s fields under its meaning, and finds a word by them', async () => {
    mount();
    inst().emit('words:dictionary', true);
    await settle();
    const entry = q('.hx-dict-entry[data-word="payment"]');
    expect([...entry.querySelectorAll('.hx-dict-field')].map((p) => p.textContent)).toEqual(['Name it: the past tense: <b>paid</b>, never owed.']);
    expect(q('.hx-dict-entry[data-word="invoice"] .hx-dict-field')).toBe(null);
    const field = q('[data-corn="dictionary-find"]');
    field.value = 'never owed';
    field.dispatchEvent(new Event('input', { bubbles: true }));
    expect(qa('.hx-dict-entry').map((e) => e.dataset.word)).toEqual(['payment']);
  });

  it('finds a word, and closes on Escape', async () => {
    mount();
    inst().emit('words:dictionary', true);
    await settle();
    const field = q('[data-corn="dictionary-find"]');
    field.value = 'money';
    field.dispatchEvent(new Event('input', { bubbles: true }));
    expect(qa('.hx-dict-entry').map((e) => e.dataset.word)).toEqual(['payment']);
    field.value = '';
    field.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
    expect(q('[data-corn="dictionary"]').hidden).toBe(true);
  });
});

describe('the AI coding shelf', () => {
  it('is the dictionary\'s second shelf: its words with where you meet them, and they pick nothing', async () => {
    mount();
    inst().emit('words:dictionary', true);
    await settle();
    const sheet = q('[data-corn="dictionary"]');
    expect(qa('[data-dict-shelf]').map((b) => [b.textContent, b.getAttribute('aria-pressed')])).toEqual([['This project · 2', 'true'], ['AI coding · 10', 'false']]);
    click(q('[data-dict-shelf="ai"]'));
    expect(q('[data-dict-shelf="ai"]').getAttribute('aria-pressed')).toBe('true');
    expect(sheet.textContent).toContain('These words explain cornfield; they never tag nodes.');
    expect(qa('.hx-dict-area').map((h) => h.textContent)).toEqual(['The model', 'In cornfield', 'Ways of working']);
    expect(q('[data-ai-word="run"]').textContent).toContain('Where you meet it');
    expect(sheet.querySelector('[data-corn="notice"]')).toBe(null); // the words to avoid are the project's
    expect(sheet.querySelector('[data-word-pick]')).toBe(null);
    const field = q('[data-corn="dictionary-find"]');
    field.value = 'forge';
    field.dispatchEvent(new Event('input', { bubbles: true }));
    expect(qa('.hx-dict-entry').map((e) => e.dataset.aiWord)).toEqual(['thread']);
  });

  it('is the dictionary\'s one shelf without a glossary, opened from the menu at the top right', async () => {
    mount({ words: null });
    document.body.insertAdjacentHTML('beforeend', '<button type="button" id="dictionary-btn" data-action="open-dictionary">Dictionary</button>');
    click($('dictionary-btn'));
    await settle();
    expect(q('[data-corn="dictionary"]').hidden).toBe(false);
    expect(qa('[data-dict-shelf]').map((b) => b.dataset.dictShelf)).toEqual(['ai']);
    expect(qa('.hx-dict-entry')).toHaveLength(10);
  });
});
