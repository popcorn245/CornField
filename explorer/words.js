/**
 * @module explorer/words
 *
 * The project's words on an instance (spec 0013 D3, D4, D5): the glossary the config carries (`config.words`, core/glossary.js `clientWords`), the
 * Words layer over the map, and picking words.
 *
 *   setWords(inst, raw)     the config's words (engine/source.js `applyConfig`): the glossary, its row in the Layers menu, the layer's marks. No words: no row,
 *                           no marks, nothing picked
 *   wantWords(inst, value)  words a host or the address asks for (`?words=invoice,payment`, the components' `words` property): picked as soon as the glossary is
 *                           in, the ones it does not hold dropped
 *   loadWordsLib()          loads words-lib.js, the glossary's reading and its models: a config with words does it first (a map without one never loads them)
 *   wordsOf(inst)           `{ glossary, index, picked, open }` for the pieces that show words (the dictionary, the node panel: its Words section is
 *                           words-panel-model.js's, so a map alone carries none of it)
 *
 * The Words layer: a row under Overlays, off to start and remembered like the others, with Dictionary on it. While it is on, each node's words are chips
 * under its name, and a word to avoid its name uses is a chip in the warning colour (`⚠ bill`). Picking words (from the dictionary, a chip, the node panel, a
 * search, a host) dims all but the nodes that carry them and draws each word as a pill with a dashed tie to each, in the warning colour to a node named
 * with one of its words to avoid; a bar on the map says what is picked and how to show the whole map again. The ties are drawn only while a word is picked,
 * and the layout does not move. The marks are a DOM layer over the map (as the runs' marks and the history's halos are), decoration for the eye
 * (`aria-hidden`): the words are the dictionary's and the node panel's, and the live region says what a pick lit.
 *
 * What it answers and hears (instance.js lists them):
 *   words:pick        ids | id | null (emit)   pick these words (one id picked again is let go), or none
 *   words:changed     (none) (emitted)         the glossary, the pick or whether the dictionary is open changed: the dictionary and the node panel draw their words again
 *   words:dictionary  open? (emit)             open the dictionary, or close it (the dictionary piece hears it; `open` true, false or toggled)
 *   words:section     node -> HTML | undefined the node panel's Words section (words-panel-model.js, in words-lib.js)
 *   words:draft       { node, word, used } -> { title, text }   what Start a thread about this word fills the New idea form with
 *   words:find        query -> [{ id, name, count }] | undefined   the words a search finds, for its Words group (pieces/search.js)
 */

import { announce } from './engine/keyboard.js';
import { onLayersChange, redrawLayers, setLayer } from './engine/layers.js';
import { layerOn } from './layer-model.js';
/** The Words layer's key in the Layers menu and `state.activeLayers` (words-model.js `WORDS_LAYER`) */
const WORDS_LAYER = 'words';

/** words-lib.js once loaded: the glossary's reading and the models, which a map without a glossary never loads */
let lib = null;
let loading = null;
/** Loads words-lib.js (once): the first config with words does, and a test that wants the words at once */
export function loadWordsLib() {
  if (!loading) loading = import('./words-lib.js').then((m) => { lib = m; return m; });
  return loading;
}

/** The most nodes that wear chips at once: past this the dictionary still lists them all */
export const MAX_CHIPPED = 160;
/** The most words a search lists */
export const MAX_FOUND = 5;

/** The instance's words: the glossary, its index for the map it was worked out for, what is picked and what a host asked for before the glossary came */
const memOf = (inst) => inst.slot('words', () => ({ raw: null, glossary: null, index: null, indexFor: null, picked: [], wanted: null, open: false, stops: [], layer: null, bar: null, placed: '' }));

/** `{ glossary, index, picked }`: the glossary (null without one), the words and nodes worked out for the map now, the words picked */
export function wordsOf(inst) {
  const mem = memOf(inst);
  return { glossary: mem.glossary, index: indexOf(inst), picked: mem.picked.slice(), open: mem.open };
}

/** The index for the nodes the map holds now: worked out again when the map or the glossary changes */
function indexOf(inst) {
  const mem = memOf(inst);
  if (!mem.glossary) return null;
  if (!mem.index || mem.indexFor !== inst.state.nodes) { mem.index = lib.wordIndex(mem.glossary, inst.state.nodes); mem.indexFor = inst.state.nodes; }
  return mem.index;
}

/** The colour of the Layers row's dot: the word's token, as the theme has it */
const wordColor = (inst) => { const read = inst.tokenReader(); return (read && read('--corn-word').trim()) || 'currentColor'; };

/** Whether the chips are drawn: the layer on, and not in the Work view */
const chipsOn = (inst) => !inst.state.workRows && Object.hasOwn(inst.state.layerDefaults || {}, WORDS_LAYER) && layerOn(inst.state, WORDS_LAYER);

/**
 * Takes the config's words. A glossary that comes again (a new config) keeps what was picked of it.
 * @param {ReturnType<typeof import('./instance.js').createInstance>} inst
 * @param {unknown} raw `config.words`
 */
export function setWords(inst, raw) {
  const mem = memOf(inst);
  const { state } = inst;
  mem.raw = raw;
  // A glossary to read, and words-lib.js not loaded yet: read it when it is (a newer config by then wins), as if the config came a moment later
  if (!lib && Array.isArray(raw) && raw.length) { loadWordsLib().then(() => { if (mem.raw === raw) setWords(inst, raw); }, () => {}); return; }
  mem.glossary = lib ? lib.clientGlossary(raw) : null;
  mem.index = null;
  if (!mem.glossary) {
    stop(inst);
    state.wordsRow = null;
    setPick(inst, [], { say: false });
    redrawLayers(inst);
    return;
  }
  state.wordsRow = () => lib.wordsRowOf(mem.glossary, indexOf(inst), wordColor(inst), { open: mem.open });
  wire(inst);
  const want = mem.wanted !== null ? lib.wordsParam(mem.wanted, mem.glossary) : mem.picked.filter((id) => mem.glossary.byId.has(id));
  mem.wanted = null;
  setPick(inst, want, { say: false });
  redrawLayers(inst);
}

/** Words a host or the address asks for: picked now when the glossary is in, else as soon as it comes. `null` or '' picks none */
export function wantWords(inst, value) {
  const mem = memOf(inst);
  if (!mem.glossary) { mem.wanted = value == null ? null : value; return; }
  setPick(inst, lib.wordsParam(value, mem.glossary));
}

/** Sets what is picked, lights it on the map, and says so */
function setPick(inst, ids, { say = true } = {}) {
  const mem = memOf(inst);
  const { state } = inst;
  const index = indexOf(inst);
  mem.picked = index ? ids.filter((id) => index.byWord.has(id)) : [];
  const was = state.wordPick;
  state.wordPick = index ? lib.pickOf(mem.picked, index) : null;
  if (!was && !state.wordPick) { inst.emit('words:changed'); return; }
  if (say) announce(inst, state.wordPick ? `${lib.pickLine(state.wordPick, mem.glossary)}; the rest is dimmed` : 'Showing the whole map again');
  mem.placed = '';
  inst.touchScene();
  paintBar(inst);
  if (inst.map) inst.map.render();
  inst.emit('words:changed');
}

/** Picks words: a list, one id (picked again, it is let go), or none */
export function pickWords(inst, value) {
  const mem = memOf(inst);
  if (!mem.glossary) return;
  if (value == null || value === '') { setPick(inst, []); return; }
  if (typeof value === 'string' && !value.includes(',') && mem.picked.length === 1 && mem.picked[0] === value) { setPick(inst, []); return; }
  setPick(inst, lib.wordsParam(value, mem.glossary));
}

const stage = (inst) => (inst.state.canvas && inst.state.canvas.parentElement) || null;

/** The bar on the map while words are picked: what is lit, and ✕ to show the whole map again */
function paintBar(inst) {
  const mem = memOf(inst);
  const pick = inst.state.wordPick;
  if (!pick) { if (mem.bar) { mem.bar.remove(); mem.bar = null; } return; }
  const host = stage(inst);
  if (!host) return;
  if (!mem.bar || !mem.bar.isConnected) {
    mem.bar = inst.doc.createElement('div');
    mem.bar.className = 'hx-words-bar glass';
    mem.bar.setAttribute('role', 'group');
    mem.bar.setAttribute('aria-label', 'Picked words');
    mem.bar.addEventListener('click', (e) => {
      if (e.target.closest('[data-words-unpick]')) setPick(inst, []);
      else if (e.target.closest('[data-words-dictionary]')) inst.emit('words:dictionary', true);
    });
    host.append(mem.bar);
  }
  const text = inst.doc.createElement('span');
  text.className = 'hx-words-bar-text';
  text.textContent = lib.pickLine(pick, mem.glossary);
  mem.bar.replaceChildren(text);
  mem.bar.insertAdjacentHTML('beforeend', '<button type="button" class="hx-textbtn" data-corn-kind="quiet" data-words-dictionary>Dictionary</button><button type="button" class="hx-btn hx-btn--quiet" data-corn-kind="icon" data-words-unpick aria-label="Show the whole map again" title="Show the whole map again">✕</button>');
}

/** Takes the marks off the map */
function clearMarks(inst) {
  const mem = memOf(inst);
  if (mem.layer) { mem.layer.remove(); mem.layer = null; }
  mem.placed = '';
}

const SVG = 'http://www.w3.org/2000/svg';

/**
 * Puts the chips under each node's name while the layer is on, and the picked words' pills and ties, at the camera.
 * @param {{ nodes: { id: string, x: number, y: number, r: number, alpha: number, labelSize?: number }[], version?: number }} scene
 * @param {{ x: number, y: number, zoom: number }} camera
 */
function sync(inst, scene, camera) {
  const mem = memOf(inst);
  const { state } = inst;
  const chips = mem.glossary && chipsOn(inst);
  const pick = mem.glossary && !state.workRows ? state.wordPick : null;
  if (!chips && !pick) { if (mem.layer) clearMarks(inst); return; }
  const host = stage(inst);
  if (!host) return;
  const key = `${scene.version}|${camera.x}|${camera.y}|${camera.zoom}|${chips}|${mem.picked.join(',')}|${host.clientWidth}x${host.clientHeight}`;
  if (key === mem.placed && mem.layer && mem.layer.isConnected) return;
  mem.placed = key;
  if (!mem.layer || !mem.layer.isConnected) {
    mem.layer = inst.doc.createElement('div');
    mem.layer.className = 'hx-words';
    mem.layer.setAttribute('aria-hidden', 'true');
    mem.layer.addEventListener('click', (e) => {
      const chip = e.target.closest && e.target.closest('[data-word]');
      if (chip) { e.stopPropagation(); pickWords(inst, chip.dataset.word); }
    });
    host.append(mem.layer);
  }
  const index = indexOf(inst);
  const w = host.clientWidth || 0;
  const h = host.clientHeight || 0;
  const at = (n) => ({ x: n.x * camera.zoom + camera.x, y: n.y * camera.zoom + camera.y, r: n.r * camera.zoom });
  const inView = (p) => !w || !h || (p.x > -60 && p.y > -60 && p.x < w + 60 && p.y < h + 60);
  const parts = [];
  // The chips: under the name, in the size of the label
  if (chips) {
    let n = 0;
    const real = new Map(state.nodes.map((x) => [x.id, x])); // the map's own node: the scene's carries no words
    for (const node of scene.nodes) {
      if (n >= MAX_CHIPPED) break;
      if (!(node.alpha > 0.2)) continue;
      const list = lib.chipsOf(real.get(node.id) || node, mem.glossary, index);
      if (!list.length) continue;
      const p = at(node);
      if (!inView(p) || p.r < 3) continue;
      n += 1;
      const box = inst.doc.createElement('span');
      box.className = 'hx-word-chips';
      box.dataset.node = node.id;
      const px = Math.max(11, (node.labelSize || 11) * camera.zoom);
      box.style.left = `${p.x.toFixed(1)}px`;
      box.style.top = `${(p.y + p.r + 6 + px * 1.25).toFixed(1)}px`;
      for (const c of list) {
        const chip = inst.doc.createElement('span');
        chip.className = `hx-word-chip${c.avoid ? ' hx-word-chip--avoid' : ''}`;
        chip.dataset.word = c.word;
        chip.textContent = c.avoid ? `⚠ ${c.text}` : c.text;
        box.append(chip);
      }
      parts.push(box);
    }
  }
  // The ties: a pill for each picked word, where its nodes are on screen, a dashed line to each
  if (pick) {
    const svg = inst.doc.createElementNS(SVG, 'svg');
    svg.setAttribute('class', 'hx-word-ties');
    const byId = new Map(scene.nodes.map((n) => [n.id, n]));
    pick.words.forEach((word, i) => {
      const ends = pick.ties.filter((t) => t.word === word).map((t) => ({ t, n: byId.get(t.node) })).filter((x) => x.n);
      if (!ends.length) return;
      const pts = ends.map((x) => at(x.n));
      const cx = pts.reduce((s, p) => s + p.x, 0) / pts.length;
      const top = Math.min(...pts.map((p) => p.y - p.r));
      const pill = { x: cx, y: Math.max(24, top - 48 - i * 30) };
      ends.forEach(({ t }, k) => {
        const line = inst.doc.createElementNS(SVG, 'line');
        line.setAttribute('class', `hx-word-tie${t.avoid ? ' hx-word-tie--avoid' : ''}`);
        line.setAttribute('x1', pill.x.toFixed(1));
        line.setAttribute('y1', pill.y.toFixed(1));
        line.setAttribute('x2', pts[k].x.toFixed(1));
        line.setAttribute('y2', pts[k].y.toFixed(1));
        svg.append(line);
      });
      const el = inst.doc.createElement('span');
      el.className = 'hx-word-pill';
      el.dataset.word = word;
      el.textContent = mem.glossary.byId.get(word).name;
      el.style.left = `${pill.x.toFixed(1)}px`;
      el.style.top = `${pill.y.toFixed(1)}px`;
      parts.push(el);
    });
    parts.unshift(svg);
  }
  mem.layer.replaceChildren(...parts);
  mem.layer.hidden = !parts.length;
}

/** Follows the map's paints and the layers while there is a glossary */
function wire(inst) {
  const mem = memOf(inst);
  if (mem.stops.length || !inst.map) return;
  mem.stops.push(inst.own(inst.map.onPaint((scene, camera) => sync(inst, scene, camera))));
  mem.stops.push(onLayersChange(inst, () => { mem.placed = ''; if (inst.map) inst.map.render(); }));
  // A new map (the topology came after the words, or changed): what is picked lights the new map's nodes
  mem.stops.push(inst.onSceneTouch(() => {
    if (mem.indexFor === inst.state.nodes) return;
    mem.index = null;
    mem.placed = '';
    if (mem.picked.length) inst.state.wordPick = lib.pickOf(mem.picked, indexOf(inst));
    paintBar(inst);
    inst.emit('words:changed');
  }));
}

function stop(inst) {
  const mem = memOf(inst);
  for (const s of mem.stops) { s(); inst.release(s); }
  mem.stops = [];
  clearMarks(inst);
}

/**
 * What the instance hears and answers about words: once per instance, by the map piece (pieces/map.js), so the page and a component both have it.
 * @returns {() => void} how to stop
 */
export function initWords(inst) {
  const mem = memOf(inst);
  const offs = [
    inst.on('words:pick', (value) => pickWords(inst, value)),
    inst.on('words:section', (node) => {
      const { glossary, index } = wordsOf(inst);
      if (!glossary || !node || typeof node.id !== 'string') return undefined;
      const threads = inst.ask('threads:index', node.id);
      return lib.wordsSectionHtml(node, glossary, index, { thread: !!(threads && threads.start) });
    }),
    inst.on('words:draft', ({ node, word, used } = {}) => {
      const w = mem.glossary && mem.glossary.byId.get(word);
      return w && node ? lib.threadDraft(node, w, used) : undefined;
    }),
    inst.on('words:find', (query) => {
      const { glossary, index } = wordsOf(inst);
      if (!glossary || !String(query || '').trim()) return undefined;
      return lib.findWords(glossary, query).slice(0, MAX_FOUND).map((w) => ({ id: w.id, name: w.name, count: index.byWord.get(w.id).tagged.length }));
    }),
    inst.on('words:dictionary', (open) => { mem.open = open === undefined ? !mem.open : !!open; redrawLayers(inst); inst.emit('words:changed'); }),
  ];
  // Dictionary on the Layers menu's Words row: it turns the layer on and opens the dictionary (pressed again, closes it). Dictionary in the menu at the
  // top right opens it as it is, with or without a glossary (then on its AI coding shelf)
  if (inst.root && inst.root.addEventListener) {
    offs.push(inst.listen(inst.root, 'click', (e) => {
      if (e.target && e.target.closest && e.target.closest('[data-action="open-dictionary"]')) { inst.emit('words:dictionary', true); return; }
      const press = e.target && e.target.closest ? e.target.closest('.hx-row-action[data-action="words-dictionary"]') : null;
      if (!press) return;
      if (!mem.open) setLayer(inst, WORDS_LAYER, true, { viewer: true });
      inst.emit('words:dictionary', !mem.open);
    }));
  }
  if (mem.glossary) wire(inst);
  return () => {
    offs.forEach((s) => s());
    stop(inst);
    if (mem.bar) { mem.bar.remove(); mem.bar = null; }
    inst.state.wordsRow = null;
    if (inst.state.wordPick) { inst.state.wordPick = null; inst.touchScene(); }
  };
}
