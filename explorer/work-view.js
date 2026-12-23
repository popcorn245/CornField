/**
 * @module explorer/work-view
 *
 * The Work view in cornfield's page (spec 0012 D1 to D5 and D8); its pure half is work-model.js, the server's half `GET /api/forge/work-graph`
 * (server/work-graph.js). Page code, as house.js is for the House view: it reads `location` and listens on `document`.
 *
 *   initWorkView({ offered })   once, after the config: the Work button of the view switch (shown when the config names a forge), the toggle, the clicks
 *   openWork({ select })        opens the view (the camera fits), asks the server for the work graph (once; again on Refresh and every minute while it is open),
 *                               and selects a node of it when `select` names one; closeWork() goes back to the map
 *   followWorkAddress()         `?view=work`, `?pr=`, `?issue=`, `?run=`, `?thread=` and `?spec=` (work-model.js `workAddress`): the node, or for work older than the graph's
 *                               14 days the Work list and the node panel (pieces/work-list.js `showRef`)
 *
 * What it puts on the page: the view switch's Work button, with "waiting on you" as its badge, the view's controls in the header after the View switch (spec 0015 D5:
 * **Waiting on you**, a toggle, off for all the work, and **List**, which opens the Work list (pieces/work-list.js)), the lanes' titles in screen space (the map draws the lanes' panels), the words
 * and the empty lanes shown at once while the first answer is on its way (the page stays usable: the views, the Layers menu, search), "Updating…" while a refresh
 * is (the last answer stays on the map, and a refresh that fails keeps it and says so), the map's own card when the answer is refused (signed out, not a maintainer,
 * offline: pieces/status.js), and a quiet line naming what the server could not read (`problems`). It answers the node panel's `work:panel` ask with what a node says in
 * the Work view (the Work piece draws the actions into it), the Work list's `work:pick` ask by selecting that row's node, and holds the keys of the view: N and P step through
 * the lanes, an arrow goes to the nearest node that way. The code column holds one node per area (spec 0015 D1): selecting an area opens it in place, a tap on it again
 * or clearing the selection (Escape) closes it, and selecting a node of code (a search, an address, the keyboard) opens its area; a thread folded into its proposal
 * (spec 0015 D2) selects the proposal. Every request goes through `credentialed`;
 * every word that comes from the forge is escaped or set as text, every link goes through `safeUrl` (work-model.js).
 *
 * The **Work layer** of the Map view (spec 0012 D4, work-badge-model.js and work-badges.js) shares this file's one read of the graph: turning the layer on asks for it only when the
 * Work view has not read it, shows its loading state in the layer's row, and rides the same once-a-minute poll while it is on. Off (the default) nothing here asks for anything.
 */

import { state, pageInstance } from './state.js';
import { setView } from './view.js';
import { closeDrawer } from './panels.js';
import { announce } from './engine/keyboard.js';
import { credentialed } from './engine/connection.js';
import { selectNode } from './engine/selection.js';
import { closeProposal, openProposal } from './engine/proposal.js';
import { themed as onGround } from './theme-model.js';
import { WORK_BADGE_LAYER, badgeIndex, badgeRowOf, badgeWords, openWorkHtml } from './work-badge-model.js';
import { createWorkBadges } from './work-badges.js';
import { signInUrl } from './engine/source.js';
import { mapStyleOf, workToken, workEdgeToken } from './engine/map-style.js';
import { t } from './engine/strings.js';
import { mount as mountStatus } from './pieces/status.js';
import { fitGraphToViewport, fitPadding, onPaint, pageMap, render } from './render.js';
import { isPhone } from './sheets.js';
import { WORK_KINDS, WORK_THEMES, WORK_EDGES } from '../core/schema.js';
import { workButtonName } from './waiting-model.js';
import { stepFrom } from './keyboard-model.js';
import { RUNS_POLL_MS } from './pieces/work-common.js';
import { showWorkRef, openForge, closeForge } from './forge-panel.js';
import { mount as mountInbox } from './pieces/inbox.js';
import {
  CODE_LAYER, DRAFT_LAYER, KIND_WORDS, addressOf, applyFilters, areaFor, arrowTarget, drawnEdges, landingWords, applyWorkLayout, codePanelHtml, layerRowsOf, newWorkState, nodeForAddress, openedWords, panelOf, setOpenArea, setWorkGraph, showWork, touchedBy, workAddress, workPanelHtml,
} from './work-model.js';

const GRAPH_URL = '/api/forge/work-graph';
const $ = (id) => document.getElementById(id);

let wired = false;
let offered = false;
let els = null; // { stage, bar (the header's group of the view's controls), waiting, list, busy, note, lanes, loading }
let laneEls = []; // the lanes' titles on the stage, in screen space: [{ el, name, count }]
let laneKey = null; // the lanes they were made for
let offPaint = null;
let badges = null; // the Work layer's pills over the map (work-badges.js)
let badgeWas = false; // whether the layer wanted the graph at the last look: it asks for it when it comes on
let card = null; // the map's own card (pieces/status.js)
let inbox = null; // the Work inbox over the stage (pieces/inbox.js, spec 0016)
let timer = 0;
let seq = 0; // the answer that is waited for: an older one is dropped
let wasOn = false;
let listening = []; // how to stop hearing the page's events

const inst = () => pageInstance();

/** Inbox or Graph (spec 0016 D1): the Work view opens on the Inbox; the choice is remembered like a layer */
const AS_KEY = 'cornfield.work.as';
function rememberedAs() {
  try { return localStorage.getItem(AS_KEY) === 'graph' ? 'graph' : 'inbox'; } catch { return 'inbox'; }
}
const asOf = () => { const w = work(); if (w.as !== 'inbox' && w.as !== 'graph') w.as = rememberedAs(); return w.as; };
const inInbox = () => on() && asOf() === 'inbox';
const work = () => state.work || (state.work = newWorkState());
const on = () => state.view === 'work';

/** Starts the Work view's machinery. Nothing is asked of the server until the view opens. */
export function initWorkView(opts = {}) {
  offered = opts.offered === true;
  const btn = $('preset-work-btn');
  if (btn) btn.hidden = !offered;
  work();
  mount();
  paintEdgeColors();
  if (!wired) {
    wired = true;
    const i = inst();
    document.addEventListener('click', onClick);
    document.addEventListener('keydown', onKey, true); // before the map's own keys: in this view N and P step through the lanes, and an arrow goes to the nearest node that way
    listening = [
      i.on('view', syncWork),
      i.on('layers', () => { refilter(); syncBadges(); }),
      i.on('node:words', (node) => { const items = on() ? null : badgesOf(node); return items ? `, ${badgeWords(items)}` : undefined; }), // the keyboard's landing on a badged node says its work
      i.on('work:open', ({ id }) => openWork({ select: id })),
      i.on('search:more', () => (work().status === 'ok' && !on() ? work().nodes.filter((n) => n.work) : null)),
      i.on('work:waiting', ({ total }) => paintBadge(total)),
      i.on('work:available', ({ on: available }) => { paintList(available); i.emit('layers:redraw'); syncBadges(); }),
      i.on('work:panel', (node) => panelFor(node)),
      i.on('work:pick', (ref) => pickRef(ref)),
      i.on('selection', onSelection),
      i.on('select', onTap),
      mapStyleOf(i).onChange(() => { paintEdgeColors(); if (on()) { state.workRows = layerRowsOf(work().nodes).map(themed); i.emit('layers:redraw'); i.touchScene(); render(); } }),
    ];
  }
  state.workRow = () => (offered && inst().ask('work:on') ? badgeRowOf(work(), badgeColor('pull')) : null); // the Layers menu's row under Overlays (engine/layers.js `layerRows`)
  syncWork();
  inst().emit('layers:redraw'); // the Layers menu's Work row, if the piece that says it is signed in has started already
  syncBadges();
}

/** The List toggle is shown while the Work piece is on (a forge in the config and somebody signed in); the piece says its own `aria-expanded` */
function paintList(available) {
  if (els && els.list) els.list.hidden = !available;
}

/** The colours the theme gives the Work view's lines (`--corn-work-edge-<name>`), for the scene: a name it does not set is drawn in its default (work-model.js `workEdge`) */
function paintEdgeColors() {
  const values = mapStyleOf(inst()).get().values;
  const colors = {};
  for (const name of WORK_EDGES) if (values[workEdgeToken(name)]) colors[name] = values[workEdgeToken(name)];
  state.workEdgeColors = colors;
}

/** The Work button's badge and its spoken name: "Work, 3 waiting on you" (the Work list's own words: waiting-model.js) */
function paintBadge(total) {
  const btn = $('preset-work-btn');
  if (!btn) return;
  const n = Number.isFinite(total) ? total : 0;
  const badge = btn.querySelector('[data-corn="waiting-badge"]');
  if (badge) { badge.textContent = n ? String(n) : ''; badge.hidden = !n; }
  btn.setAttribute('aria-label', workButtonName(t(inst(), 'issuesAndPrs'), n, (key) => t(inst(), key)));
  if (els) paintBar();
}

// ---------------------------------------------------------------------------
//  The page's parts
// ---------------------------------------------------------------------------
/** The header's group for the view's own controls (index.html, spec 0015 D5); a page without it gets one after the View switch, else over the map */
function controlsSlot(stage) {
  const slot = document.querySelector('[data-corn="view-controls"]');
  if (slot) return slot;
  const made = document.createElement('div');
  made.className = 'hx-view-controls';
  made.dataset.corn = 'view-controls';
  made.setAttribute('role', 'group');
  made.setAttribute('aria-label', 'Work view');
  const view = document.querySelector('[data-corn="view-switch"]');
  if (view) view.after(made); else stage.append(made);
  return made;
}

function mount() {
  const stage = state.canvas ? state.canvas.parentElement : null;
  if (!stage || (els && els.stage === stage && els.bar.isConnected && stage.contains(els.lanes))) return;
  const bar = controlsSlot(stage);
  bar.hidden = true;
  bar.innerHTML = '<span class="hx-work-as" role="group" aria-label="Show the work as"><button type="button" class="hx-view-control" data-corn="work-chip" data-corn-kind="secondary" data-work-as="inbox" aria-pressed="true" title="What needs you, in a queue (G switches)">Inbox</button><button type="button" class="hx-view-control" data-corn="work-chip" data-corn-kind="secondary" data-work-as="graph" aria-pressed="false" title="The lanes of work and the code they touch (G switches)">Graph</button></span>'
    + '<button type="button" class="hx-view-control" data-corn="work-chip" data-corn-kind="secondary" data-work-toggle="waiting" aria-pressed="false" title="Show only what waits on you; the rest is dimmed">Waiting on you</button>'
    + '<button type="button" class="hx-view-control" data-corn="work-chip" data-corn-kind="secondary" data-action="toggle-forge" aria-expanded="false" aria-controls="forge-panel" aria-label="Work list" title="The lists of issues, pull requests, proposals, threads, runs and deploys" hidden>List</button>'
    + '<span class="hx-work-busy" hidden>Updating…</span>';
  const note = document.createElement('p');
  note.className = 'hx-work-note';
  note.dataset.corn = 'work-note';
  note.hidden = true;
  // The lanes' titles: lines of the page over the map, in screen space, so they read at any zoom (the map draws the lanes' panels)
  const lanes = document.createElement('div');
  lanes.className = 'hx-work-lanes';
  lanes.dataset.corn = 'work-lanes';
  lanes.setAttribute('aria-hidden', 'true');
  lanes.hidden = true;
  // What the page shows while the first answer is on its way (a big repository takes seconds): the lanes, empty, and the words; the page stays usable under it
  const loading = document.createElement('div');
  loading.className = 'hx-work-loading';
  loading.dataset.corn = 'work-loading';
  loading.hidden = true;
  loading.innerHTML = `<div class="hx-work-skeleton" aria-hidden="true">${['Talk', 'Decide', 'Build', 'Ship', 'Code it touches'].map((name) => `<div class="hx-work-skel-lane"><span class="hx-work-lane-title">${name}</span><i></i><i></i><i></i><i></i></div>`).join('')}</div>`
    + '<p class="hx-work-loading-text" role="status">Reading the work from the forge. A big repository can take several seconds the first time; the page works meanwhile.</p>';
  stage.append(lanes, loading, note);
  els = { stage, bar, as: bar.children[0], waiting: bar.children[1], list: bar.children[2], busy: bar.children[3], note, lanes, loading };
  if (inbox) inbox.destroy();
  inbox = mountInbox(stage, {
    pick: (id) => pick(id, { frame: false, source: 'link' }),
    act: (id, key) => actOn(id, key),
    announce: (words) => announce(inst(), words),
    colorOf: (kind) => badgeColor(kind),
    say: (key) => t(inst(), key),
    showOnMap: (id) => showOnMap(id),
    toGraph: () => setAs('graph'),
    refresh: () => paintInbox(),
    warm: (id) => { const node = work().nodes.find((n) => n.id === id); if (node && node.item) inst().emit('work:warm', node.item); },
  });
  paintList(!!inst().ask('work:on')); // the List toggle is there while the Work piece is on: a signed-in maintainer of a forge
  if (offPaint) offPaint();
  if (badges) badges.destroy();
  badges = createWorkBadges({ stage, state, style: () => mapStyleOf(inst()).get(), colorOf: badgeColor, wanted: badgesDrawn });
  offPaint = onPaint((scene, camera) => { paintLanes(scene, camera); badges.sync(scene, camera); });
  watchSize(stage);
  card = mountStatus(stage, inst(), { follow: false, onRetry: () => load({ again: true }), focusMap: () => { if (state.canvas) state.canvas.focus(); } });
}

/** The map's box changed (a window resized, a phone turned): the lanes are laid out again for it, and fitted, as they were when the answer came */
let sizeKey = '';
let sizeTimer = 0;
function watchSize(stage) {
  const Observer = typeof ResizeObserver === 'undefined' ? null : ResizeObserver;
  if (!Observer) return;
  sizeKey = `${stage.clientWidth}x${stage.clientHeight}`;
  new Observer(() => {
    const key = `${stage.clientWidth}x${stage.clientHeight}`;
    if (key === sizeKey) return;
    sizeKey = key;
    clearTimeout(sizeTimer);
    sizeTimer = setTimeout(() => {
      if (!on() || work().status !== 'ok') return;
      applyWorkLayout(state, { phone: isPhone() });
      inst().touchScene();
      fitGraphToViewport(fitPadding());
      render();
    }, 150);
  }).observe(stage);
}

/** The lanes' titles, over the map in screen space: centred over their lane and held at the map's top while the lane is in view (a phone's: at the lane's top left, under the controls on the map) */
function paintLanes(scene, camera) {
  if (!els) return;
  const w = work();
  const show = on() && !inInbox() && w.status === 'ok' && w.lanes.length > 0;
  els.lanes.hidden = !show;
  if (!show) return;
  if (laneKey !== w.lanes) {
    laneKey = w.lanes;
    els.lanes.textContent = '';
    laneEls = w.lanes.map((l) => {
      const el = document.createElement('div');
      el.className = 'hx-work-lane-title';
      const name = document.createElement('span');
      name.textContent = l.name;
      const count = document.createElement('span');
      count.className = 'hx-work-lane-count';
      count.textContent = String(l.count);
      el.append(name, count);
      els.lanes.append(el);
      return { el, lane: l };
    });
  }
  const phone = isPhone();
  const top = phone ? phoneTop() : STICKY_TOP;
  for (const { el, lane } of laneEls) {
    const left = camera.x + lane.x * camera.zoom;
    const right = left + lane.w * camera.zoom;
    const topPx = camera.y + lane.y * camera.zoom;
    const bottomPx = topPx + lane.h * camera.zoom;
    // a phone's title stays at its lane's top and goes when that is under the controls on the map; a desktop's is held at the map's top while the lane is in view
    const seen = right > 0 && left < els.stage.clientWidth && bottomPx > 40 && topPx < els.stage.clientHeight && !(phone && topPx + 8 < top);
    el.style.visibility = seen ? 'visible' : 'hidden';
    if (!seen) continue;
    const y = phone ? topPx + 8 : Math.min(Math.max(topPx + 10, top), bottomPx - 44);
    el.classList.toggle('is-held', !phone && y > topPx + 12);
    el.style.maxWidth = `${Math.max(40, right - left - 12)}px`;
    el.style.top = `${Math.round(y)}px`;
    if (phone) { el.style.left = `${Math.round(Math.max(left, 0) + 10)}px`; el.style.transform = 'none'; } else { el.style.left = `${Math.round((left + right) / 2)}px`; el.style.transform = 'translateX(-50%)'; }
  }
}
/** The line the lanes' titles hold under, in px from the top of the stage: the map's top, now that the view's controls are in the header (spec 0015 D5) */
const STICKY_TOP = 12;
/** A phone's: under the row the Layers chip and the view's controls sit on, on the map (measured: the controls wrap to a second row when the words are long) */
const STICKY_TOP_PHONE = 72;
function phoneTop() {
  const tools = document.querySelector('.hx-view-tools');
  if (!tools || !els) return STICKY_TOP_PHONE;
  const bottom = tools.getBoundingClientRect().bottom - els.stage.getBoundingClientRect().top;
  return bottom > 0 ? Math.round(bottom + 12) : STICKY_TOP_PHONE;
}

function paintBar() {
  if (!els) return;
  const w = work();
  els.bar.hidden = !on();
  els.waiting.setAttribute('aria-pressed', String(!!w.waiting)); // the Work button's badge says how many; the toggle says only that it is on
  els.waiting.hidden = inInbox(); // the Inbox is what waits on you, in a queue: dimming is the Graph's
  for (const b of els.as.querySelectorAll('[data-work-as]')) {
    b.setAttribute('aria-pressed', String(b.dataset.workAs === asOf()));
    b.textContent = b.dataset.workAs === 'inbox' ? t(inst(), 'inbox') : t(inst(), 'graph'); // the page's words (core/strings.js)
  }
  if (els.stage) els.stage.classList.toggle('is-inbox', inInbox());
  pageMap().setCovered(inInbox() && w.status === 'ok'); // the queue lies over the whole map: nothing is drawn under it
  els.busy.hidden = !(on() && w.status === 'ok' && w.updating);
  els.loading.hidden = !(on() && w.status === 'loading');
  const lines = [...(w.stale ? [w.stale] : []), ...(w.lastError ? [w.lastError] : []), ...w.problems.map((p) => p.text)];
  els.note.hidden = !on() || !lines.length;
  els.note.textContent = lines.length ? lines.slice(0, 2).join(' ') + (lines.length > 2 ? ` and ${lines.length - 2} more.` : '') : '';
  paintInbox();
}

/** The Inbox drawn from the last answer, the selection marked (spec 0016); hidden in the Graph and off the Work view */
function paintInbox() {
  if (!inbox) return;
  const w = work();
  inbox.paint(w.graph, { on: inInbox() && w.status === 'ok', selected: state.selectedNode ? state.selectedNode.id : null, scene: { nodes: w.nodes, edges: w.edges } });
}

/** Inbox or Graph (spec 0016 D1), remembered; the Graph is fitted again as it comes back */
function setAs(as) {
  const w = work();
  if (asOf() === as) return;
  w.as = as;
  try { localStorage.setItem(AS_KEY, as); } catch { /* remembering is a convenience */ }
  paintBar();
  if (on() && w.status === 'ok' && as === 'graph') { applyWorkLayout(state, { phone: isPhone() }); inst().touchScene(); fitGraphToViewport(fitPadding()); render(); }
  if (as === 'inbox' && inbox) inbox.focus();
  announce(inst(), as === 'inbox' ? 'Inbox.' : 'Graph: the lanes of work.');
}

/** Where each of a row's actions is in the node panel (inbox-model.js ACTIONS): the control the row names, never just the first one there */
const ACTION_AT = Object.freeze({
  review: '[data-work-action="review"]',
  'review-change': '[data-work-action="review"]',
  land: '[data-forge-merge]',
  rerun: '[data-forge-rerun]',
  retry: '[data-forge-retry]',
  agent: '[data-forge-agent]',
  answer: 'textarea',
  reply: 'textarea, a[href*="/issues/"], a[href*="/pull/"]',
  logs: 'a[href*="/actions/"], a[href*="log"]',
});

/** …and the words such a control starts with, for one that carries no marker (a Land it that is off) */
const ACTION_WORDS = Object.freeze({ review: 'review', 'review-change': 'review', land: 'land it', rerun: 're-run', retry: 'start again', agent: 'start an agent' });

/**
 * A row's action (spec 0016 D5, D6): its piece of work is selected and the node panel's own control for that action is pressed, with the confirm step it has there.
 * A run that is done lands its pull request, so that is what is selected. A field (an answer) or a link (a reply, logs) takes the focus and is not followed; a control
 * that is off says why (its title) and is not pressed; one that is not there leaves the focus on the panel's actions.
 */
function actOn(id, key) {
  let target = id;
  if (key === 'land' && id.startsWith('run:')) {
    const run = work().nodes.find((n) => n.id === id);
    const pull = run && run.item && run.item.pull;
    if (pull && Number.isInteger(pull.number)) target = `pull:${pull.number}`;
  }
  if (!pick(target, { frame: false, source: 'link' })) return;
  const t0 = Date.now();
  const press = () => {
    const panel = document.querySelector('[data-corn="node-panel"]');
    const bar = panel ? panel.querySelector('[data-corn="actions"]') : null;
    const at = ACTION_AT[key];
    const word = ACTION_WORDS[key];
    const found = panel && at ? [...panel.querySelectorAll(at)] : [];
    if (panel && word) for (const el of panel.querySelectorAll('[data-corn="actions"] button, [data-corn="section"] button')) if (!found.includes(el) && el.textContent.trim().replace(/\s*…$/, '').toLowerCase().startsWith(word)) found.push(el); // a control that is off may carry no marker: its words say which
    const live = found.find((el) => !el.disabled);
    if (live) {
      if (live.tagName === 'BUTTON') live.click();
      else live.focus(); // a field to write in, or a link: the viewer goes on from there
      return;
    }
    if (found.length) { found[0].focus(); announce(inst(), found[0].title || 'It cannot be done yet: the panel says why.'); return; }
    if (Date.now() - t0 < 2000) { setTimeout(press, 60); return; } // the Work piece draws a piece of work's actions once what it needs is read
    const first = bar && bar.querySelector('button:not([disabled]), a[href]');
    if (first) first.focus();
    announce(inst(), 'Its actions are in the panel.');
  };
  setTimeout(press, 0);
}

/** The view opened or closed: the button, the bar, the stage; the map's own layers are back when it closed (work-model.js `leaveWork`) */
function syncWork() {
  const open = on();
  const btn = $('preset-work-btn');
  if (btn) btn.setAttribute('aria-pressed', String(open));
  const stage = state.canvas ? state.canvas.parentElement : null;
  if (stage) stage.classList.toggle('is-work', open);
  paintBar();
  if (open !== wasOn) {
    if (open) paintBadge(work().counts.waiting);
    inst().emit('layers:redraw'); // the Layers menu lists the Work view's rows from the first moment, the answer here or not, and the map's own again (with the Work layer's row) when the view is left
    wasOn = open;
    armPoll();
    if (!open) {
      if (card) card.clear();
      closeForge({ restoreFocus: false }); // the list is the Work view's
      if (!state.selectedNode) inst().emit('node:close'); // a piece of work the node panel showed from the lists, with nothing selected
    }
  }
}

/** The one poll: every minute while the Work view is open, or the Work layer is on (the same read, never a second one) */
function armPoll() {
  clearTimeout(timer);
  if (on() || layerWanted()) timer = setTimeout(poll, RUNS_POLL_MS);
}

function poll() {
  clearTimeout(timer);
  if (!on() && !layerWanted()) return;
  // a read on its way is this minute's: a slow forge is never asked twice at once (one that has had no answer for five minutes is given up for a new one)
  if (document.visibilityState !== 'hidden' && !(reading && Date.now() - reading.at < STALLED_MS)) load({ again: true, quiet: true });
  timer = setTimeout(poll, RUNS_POLL_MS);
}

// ---------------------------------------------------------------------------
//  The Work layer on the Map view (spec 0012 D4)
// ---------------------------------------------------------------------------

/** Whether the viewer has the Work layer on and there is a forge to read: it is what asks for the graph (not the layer's state in the Work view, which has its own layers) */
const layerWanted = () => offered && state.activeLayers[WORK_BADGE_LAYER] === true && !!inst().ask('work:on');
/** The index of what is drawn: only on the Map view, with no proposal under review (its marks are the review's), and once the answer is here; null otherwise */
const badgesDrawn = () => (layerWanted() && state.view === 'orbit' && !state.proposal && work().status === 'ok' ? work().badges : null);
/** The open work touching a node, when the layer is drawing it: the node panel and the keyboard's words read it */
const badgesOf = (node) => { const index = badgesDrawn(); return index && node ? index.get(node.id) || null : null; };
/** A kind's colour as the pill is drawn: the theme's token, deepened on a light ground as the map's own are */
const badgeColor = (kind) => onGround(colorOf(kind), state.theme);

/** The layer came on or went off (or the forge became reachable): the first time it is on, the graph is asked for unless the Work view has it */
function syncBadges() {
  const want = layerWanted();
  if (want === badgeWas) return;
  badgeWas = want;
  armPoll();
  const w = work();
  if (want && w.status !== 'ok' && w.status !== 'loading') load({});
  else render();
  inst().emit('work:changed'); // a node panel open on a badged node shows its Open work, or no longer does
}

// ---------------------------------------------------------------------------
//  Opening, and the answer
// ---------------------------------------------------------------------------

/**
 * Opens the Work view, asks for the work graph (once per opening; again on Refresh and on the poll), and selects `select` (a node id) when the answer has it.
 * @param {{ select?: string | null, ask?: { kind: string, key: string } | null }} [opts]
 * @returns {Promise<boolean>} whether the answer arrived
 */
export async function openWork({ select = null, ask = null } = {}) {
  const i = inst();
  if (!on()) {
    if (state.proposal) closeProposal(i); // a review holds the map: it ends before the view of work begins
    closeDrawer();
    setView('work');
  }
  syncWork();
  const ok = await load({ select, ask });
  return ok;
}

/** Back to the map (the Map button's way) */
export function closeWork() {
  if (!on()) return;
  closeDrawer();
  setView('orbit');
}

/** The read on its way, if there is one: what its answer is to be used for. The Work view and the Work layer share it: a second ask while it is on its way waits for it, never starts another */
let reading = null;
/** How long a read on its way keeps the minute's poll from asking again */
const STALLED_MS = 5 * RUNS_POLL_MS;

/**
 * Reads the graph (spec 0012 D7): once at a time. Asked while a read is on its way (the Work layer's, or the view's), it waits for that one and adds what it wants done with the answer
 * (a node to select). An answer that says it is an old one, the forge being read behind it (`refreshing`: server/forge-routes.js), is drawn at once and followed by a read that waits for the new one
 * (`wait`), which is drawn if it says something else. A refresh (`again`) or the minute's poll starts a read of its own, which takes over what the read it replaces was to do (its answer is dropped).
 */
function load({ select = null, ask = null, again = false, quiet = false, wait = false } = {}) {
  if (reading && !again && !quiet) {
    if (select) reading.select = select;
    if (ask) reading.ask = ask;
    reading.quiet = false;
    return reading.done;
  }
  if (reading) { // the read on its way is dropped for this one: the node it was to select, and its being said, are this one's now
    select = select || reading.select;
    ask = ask || reading.ask;
    quiet = quiet && reading.quiet;
  }
  const mine = { select, ask, quiet, wait, done: null, at: Date.now() };
  mine.done = fetchGraph(mine, again).finally(() => { if (reading === mine) reading = null; });
  reading = mine;
  return mine.done;
}

async function fetchGraph(request, again) {
  const i = inst();
  const mine = ++seq;
  const w = work();
  const have = w.status === 'ok';
  if (!have) {
    // The first answer: the page says so at once (the lanes, empty, and the words) and stays usable; the answer may take seconds on a big repository
    w.status = 'loading';
    card.clear();
    paintBar();
    if (!on()) i.emit('layers:redraw'); // the Work layer's row says "reading…"
    announce(i, 'Work: reading the work from the forge.');
  } else if (!request.quiet) { w.updating = true; paintBar(); } // a refresh keeps the last answer on the map until the new one is here
  let res;
  try {
    res = await credentialed(i)(request.wait ? `${GRAPH_URL}?wait=1` : GRAPH_URL, { headers: { accept: 'application/json', ...(again && !request.quiet ? { 'cache-control': 'no-cache' } : {}) } }); // Refresh asks the forge again
  } catch {
    if (mine !== seq) return false;
    return refuse(i.offline() ? { state: 'offline' } : { state: 'server', message: 'cornfield could not be reached.' }, request.quiet && !request.wait);
  }
  if (mine !== seq) return false;
  if (res.status === 401 || res.status === 403) return refuse({ state: 'sign-in', status: res.status, signIn: signInUrl(location.origin, location.href) }, request.quiet && !request.wait);
  let body = null;
  try { body = await res.json(); } catch { body = null; }
  if (mine !== seq) return false;
  if (!res.ok || !body || body.ok === false || !Array.isArray(body.nodes)) {
    const words = res.status === 404 ? 'This server does not answer for the map of work yet: update cornfield.' : body && typeof body.error === 'string' ? body.error.slice(0, 200) : `The server answered ${res.status}.`;
    return refuse({ state: 'server', message: words }, request.quiet && !request.wait); // a read that was waited for is said: what is drawn may be hours old
  }
  return arrive(body, request);
}

/**
 * The answer could not be had. With nothing read yet, it is said in the map's own card. With an answer on the map, the map keeps it (a refresh that fails does not wipe
 * what is drawn): the line under the toggles says what failed, except for a sign-in that ended, which the card says over the map.
 */
function refuse(detail, quiet) {
  const w = work();
  w.updating = false;
  if (w.status === 'ok' && detail.state !== 'sign-in') {
    if (!quiet) { w.lastError = `Could not update the work: ${detail.state === 'offline' ? 'you are offline' : detail.message || 'it could not be read'}. This is what was read earlier.`; announce(inst(), 'Work: it could not be updated. Showing what was read earlier.'); }
    paintBar();
    return false;
  }
  if (quiet && w.status === 'ok') return false;
  const again = quiet && w.status === detail.state; // the minute's poll found the same refusal: the card stays, and nothing is said again
  w.status = detail.state;
  w.nodes = [];
  w.edges = [];
  w.counts = { work: 0, code: 0, waiting: 0 };
  w.problems = [];
  w.stale = '';
  w.lastError = '';
  w.badges = new Map();
  if (on()) { showWork(state); applyWorkLayout(state, { phone: isPhone() }); inst().touchScene(); inst().emit('layers:redraw'); render(); } else { inst().emit('layers:redraw'); render(); } // off the Work view the layer's row says why: the map shows no card for it
  if (on()) card.show(detail);
  paintBar();
  paintBadge(0);
  inst().emit('work:changed');
  if (!again) announce(inst(), `Work: ${detail.state === 'sign-in' ? (detail.status === 403 ? 'this map is for the maintainers.' : 'sign in to see the work.') : detail.state === 'offline' ? 'you are offline.' : 'it could not be read.'}`);
  return false;
}

/** What an answer says of its own age when the forge could not be asked again */
const staleOf = (body) => (typeof body.stale === 'string' ? body.stale.slice(0, 200) : '');
/** What the last answer said, and the map it was drawn over: the next one, if it says the same, is not drawn again */
let drawn = null;
/** After an old answer (`refreshing`), the new one: waited for in the background, "Updating…" shown meanwhile; what could not be found in the old one is looked for in it */
function followUp(body, { select = null, ask = null } = {}) {
  if (body.refreshing !== true) return false;
  reading = null; // the read that brought this answer has done what it was for: the next takes nothing over from it
  return load({ select, ask, quiet: true, wait: true });
}

function arrive(body, { select, ask, quiet }) {
  const i = inst();
  const w = work();
  const first = w.status !== 'ok';
  const before = state.selectedNode ? state.selectedNode.id : null;
  const base = state.baseNodes && state.baseNodes.length ? state.baseNodes : (w.saved ? w.saved.nodes : state.nodes);
  const baseEdges = state.baseNodes && state.baseNodes.length ? state.baseEdges : (w.saved ? w.saved.edges : state.edges); // its ownership edges say which area a node is in
  const had = w.badges ? w.badges.size : -1;
  const says = JSON.stringify([body.nodes, body.edges, body.problems]);
  if (quiet && !first && !select && !ask && drawn && drawn.says === says && drawn.base === base) { // the same work as is drawn (most minutes): nothing is laid out or drawn again
    w.updating = false;
    w.lastError = '';
    w.stale = staleOf(body);
    paintBar();
    followUp(body);
    return true;
  }
  drawn = { says, base };
  setWorkGraph(state, body, base, baseEdges);
  w.badges = badgeIndex(w.nodes, w.edges);
  w.status = 'ok';
  w.updating = body.refreshing === true;
  w.lastError = '';
  w.stale = staleOf(body);
  card.clear();
  if (on()) {
    showWork(state);
    applyWorkLayout(state, { phone: isPhone() });
    state.workRows = layerRowsOf(w.nodes).map(themed);
    i.touchScene();
    i.emit('layers:redraw');
    if (first || !quiet) fitGraphToViewport(fitPadding()); // the lanes under the toggles, the names at the edge on screen too (work-model.js `layoutWork`)
    render();
    if (before && !state.selectedNode) i.emit('node:close');
  }
  paintBar();
  paintBadge(w.counts.waiting);
  i.emit('work:changed'); // the node panel's section for the work touching its node is drawn again, if it says something else now
  if (!on()) { // the Map view: the Work layer's badges, from the same answer
    if (first || !quiet || had !== w.badges.size) i.emit('layers:redraw'); // the row's count
    render(); // the badges are drawn from this answer
    followUp(body);
    if ((first || !quiet) && badgesDrawn()) announce(i, `Work layer: ${w.badges.size} ${w.badges.size === 1 ? 'node has' : 'nodes have'} open work.`);
    return true;
  }
  // One sentence: the live region says only the last thing it is given, so what the view opened on and the node an address asked for are said together
  const opened = first || !quiet ? openedWords(w.counts) : '';
  const id = select || nodeForAddress(ask, w.nodes);
  if ((select || (ask && ask.kind && !ask.bad)) && body.refreshing === true && !w.nodes.some((n) => n.id === id)) { // newer than this old answer, perhaps: the one on its way says
    if (opened) announce(i, opened);
    return followUp(body, { select, ask });
  }
  followUp(body);
  if (id && pick(id)) {
    const shown = shownInOrder();
    const node = state.selectedNode;
    announce(i, `${opened} ${landingWords(node, shown.indexOf(node), shown.length)}`.trim());
  } else if (ask && ask.kind) {
    // Work older than the graph's window (a link posted in chat weeks ago) is in the Work list: the list opens on its tab and the node panel shows it, as a row of the list does
    if (ask.bad) announce(i, `${ask.bad} ${opened}`.trim());
    else {
      announce(i, `${KIND_WORDS[ask.kind]} ${ask.key} is not in the work drawn here: the Work list looks for it. ${opened}`.trim());
      openForge({ tab: LIST_TAB[ask.kind], quiet: true }); // what the node panel shows is said, not the list's count
      showWorkRef(ask.kind, ask.key).catch(() => {});
    }
  } else if (opened) announce(i, opened);
  return true;
}

/** The Work list's tab for a kind of work (its names are the tabs': pieces/work-common.js TABS) */
const LIST_TAB = Object.freeze({ pull: 'pulls', issue: 'issues', thread: 'threads', run: 'work', deploy: 'deploys', proposal: 'specs' });

/** The nodes N and P step through, in the lanes' order: what is shown */
const shownInOrder = () => work().order.map((id) => state.nodes.find((n) => n.id === id)).filter((n) => n && !n.hidden);

/** The row's dot is the colour the map draws the kind in, the theme's token when it sets one */
function themed(row) {
  const kind = WORK_KINDS.find((k) => `work-${k}` === row.key);
  const values = mapStyleOf(inst()).get().values;
  return kind && values[workToken(kind)] ? { ...row, color: values[workToken(kind)] } : row;
}

/** A layer went on or off: what is hidden is worked out again, the lanes are laid out for what is shown, and the camera fits them */
function refilter() {
  if (!on()) return;
  const w = work();
  applyFilters(w.nodes, w.edges, { layers: w.layers, waiting: w.waiting, open: w.open });
  state.edges = drawnEdges(w.nodes, w.edges, w.open); // an open area's ties to the nodes it shows
  const sel = state.selectedNode;
  applyWorkLayout(state, { phone: isPhone() });
  state.workRows = layerRowsOf(w.nodes).map(themed);
  inst().touchScene();
  if (sel && sel.hidden) inst().emit('node:close');
  fitGraphToViewport(fitPadding());
  render();
}

/** Selects a node of the view by id: the panel opens, the camera follows (as a search's choice does) */
export function pick(id, { frame = true, source = 'link' } = {}) {
  let node = state.nodes.find((n) => n.id === id);
  if (node && node.foldedInto) node = state.nodes.find((n) => n.id === node.foldedInto); // a spec pull request's thread: its proposal (spec 0015 D2)
  if (!node) return false;
  const layer = node.draft ? DRAFT_LAYER : node.work ? `work-${node.work}` : CODE_LAYER;
  if (node.hidden && work().layers[layer] === false) { work().layers[layer] = true; refilter(); }
  openAreaOf(node); // a node of code: its area opens in place (spec 0015 D1)
  selectNode(inst(), node, { frame, source });
  return true;
}

// ---------------------------------------------------------------------------
//  The code column's areas (spec 0015 D1): one open at a time, in place
// ---------------------------------------------------------------------------

/** Opens an area (null: closes the open one) and lays the view out again where it is: the camera stays, and what is open is said */
function openArea(id, { say = true } = {}) {
  if (!on() || work().status !== 'ok' || !setOpenArea(state, id)) return false;
  applyWorkLayout(state, { phone: isPhone() });
  state.workRows = layerRowsOf(work().nodes).map(themed);
  inst().touchScene();
  render();
  if (say) {
    const area = id ? work().nodes.find((n) => n.id === id) : null;
    if (area) announce(inst(), `${area.label} open: ${area.drawn} ${area.drawn === 1 ? 'node' : 'nodes'} of code.`);
  }
  return true;
}

/** The area of a node of code, opened (a search's choice, an address, a step of the keyboard to it); nothing for a piece of work */
function openAreaOf(node) {
  const id = areaFor(node);
  if (id && id !== work().open) openArea(id, { say: false });
}

/** Moments ago, the selection opened this area: the tap that chose it is not a second press (`onTap`) */
let opened = null;

/**
 * The selection changed. A node of code opens its area; nothing selected (Escape, a click on the background) closes it; a thread folded into its proposal
 * selects the proposal (spec 0015 D2: it is not drawn, the proposal stands for it).
 */
function onSelection({ node: picked }) {
  if (!on() || work().status !== 'ok') return;
  paintInbox();
  if (!picked) { openArea(null); return; }
  const node = work().nodes.find((n) => n.id === picked.id); // the view's own node (a tap names the scene's)
  if (!node) return;
  if (node.foldedInto) { const into = state.nodes.find((n) => n.id === node.foldedInto); if (into) selectNode(inst(), into, { frame: true, source: 'link' }); return; }
  const id = areaFor(node);
  if (!id || id === work().open) return;
  openArea(id, { say: false });
  if (node.area) { opened = id; queueMicrotask(() => { opened = null; }); }
}

/** A tap on the map's node: on the area that is selected already, it opens or closes it (the first tap selected it, and the selection opened it) */
function onTap(picked) {
  const node = picked && on() ? work().nodes.find((n) => n.id === picked.id) : null;
  if (!node || !node.area) return;
  if (opened === node.id) { opened = null; return; }
  if (!state.selectedNode || state.selectedNode.id !== node.id) return; // the selection opens it
  if (openArea(work().open === node.id ? null : node.id)) inst().emit('node:show', { node: state.selectedNode, frame: false }); // the panel's lines say what is drawn now
}

/** "Waiting on you" on or off (off is all the work): everything that does not wait is dimmed (spec 0012 D3, 0015 D5) */
function setWaiting(on_) {
  const w = work();
  if (w.waiting === on_) return;
  w.waiting = on_;
  applyFilters(w.nodes, w.edges, { layers: w.layers, waiting: w.waiting, open: w.open });
  inst().touchScene();
  paintBar();
  render();
  announce(inst(), on_ ? `Showing what waits on you: ${w.counts.waiting}.` : 'Showing all work.');
}

// ---------------------------------------------------------------------------
//  The node panel's words for a node
// ---------------------------------------------------------------------------
/** The kind's colour as the map draws it: the theme's token, else the default (the style goes on through `data-style`, which a host's CSP allows) */
const colorOf = (kind) => { const v = mapStyleOf(inst()).get().values[workToken(kind)]; return /^#[0-9a-f]{3,8}$/i.test(v || '') ? v : WORK_THEMES[kind] ? WORK_THEMES[kind].color : ''; };

/**
 * What the node panel shows for a node (`work:panel`): a piece of work, replaced (the Work piece draws its actions into it: pieces/work-paint.js `paintDetail`); a node of code in
 * the Work view, with the work that touches it first (work-model.js builds the markup). A piece of work the graph does not hold (`old`, shown from the Work list or a link) is
 * shown the same way in any view.
 */
function panelFor(node) {
  if (!node) return undefined;
  const w = work();
  if (node.work && (on() || node.old)) {
    const p = node.old ? panelOf(node, [], []) : panelOf(node, w.nodes, w.edges);
    return { replace: true, badge: p.kind, title: p.title, html: workPanelHtml(p, node, { color: colorOf }) };
  }
  if (on()) return { replace: false, html: codePanelHtml(node, touchedBy(node, w.nodes, w.edges), { color: colorOf }) };
  const items = badgesOf(node); // the Map view with the Work layer on: the open work touching the node, each a link into the Work view
  return items ? { replace: false, html: openWorkHtml(items, { color: colorOf, address: (id) => { const n = w.nodes.find((x) => x.id === id); return n ? addressOf(n) : null; } }) } : undefined;
}

/** A row of the Work list (or a link) names a piece of work: its node is selected on the map, with the camera on it, and the live region says where it is; false when the view does not draw it */
function pickRef(ref) {
  if (!on() || work().status !== 'ok') return false;
  const id = nodeForAddress(ref, work().nodes);
  if (!id || !pick(id, { frame: true, source: 'link' })) return false;
  const shown = shownInOrder();
  const node = state.selectedNode;
  if (node) announce(inst(), landingWords(node, shown.indexOf(node), shown.length));
  return true;
}

// ---------------------------------------------------------------------------
//  Keys (the map's own are for the other views: Shift and an arrow still pan, the rest are the map's)
// ---------------------------------------------------------------------------
function onKey(e) {
  if (on() && !e.defaultPrevented && !e.ctrlKey && !e.metaKey && !e.altKey && (e.key === 'g' || e.key === 'G') && !(e.target && e.target.closest && e.target.closest('input, textarea, select, [contenteditable="true"]'))) {
    e.preventDefault();
    setAs(asOf() === 'inbox' ? 'graph' : 'inbox');
    return;
  }
  if (!on() || e.defaultPrevented || e.ctrlKey || e.metaKey || e.altKey || !state.canvas || e.target !== state.canvas) return;
  const shown = shownInOrder();
  if (!shown.length) return;
  const from = state.selectedNode;
  let to = null;
  if (e.key === 'n' || e.key === 'N' || e.key === ']') to = stepFrom(shown, from && from.id, 1);
  else if (e.key === 'p' || e.key === 'P' || e.key === '[') to = stepFrom(shown, from && from.id, -1);
  else if (e.key.startsWith('Arrow') && !e.shiftKey) to = from ? arrowTarget(state.nodes, from, e.key) : shown[0];
  else return;
  e.preventDefault();
  e.stopImmediatePropagation();
  if (!to) { announce(inst(), 'No node that way.'); return; }
  selectNode(inst(), to, { frame: true, source: 'keyboard' });
  announce(inst(), landingWords(to, shown.indexOf(to), shown.length));
}

// ---------------------------------------------------------------------------
//  Clicks
// ---------------------------------------------------------------------------
function onClick(e) {
  const t_ = e.target && e.target.closest ? e.target : null;
  if (!t_) return;
  if (t_.closest('[data-action="preset-work"]')) { if (on()) closeWork(); else openWork(); return; }
  if (t_.closest('[data-action="refresh-forge"]') && on()) { load({ again: true }); return; }
  if (t_.closest('[data-work-toggle="waiting"]') && on()) { setWaiting(!work().waiting); return; }
  const as = t_.closest('[data-work-as]');
  if (as && on()) { setAs(as.dataset.workAs); return; }
  const act = t_.closest('[data-work-action]');
  if (!act) return;
  if (act.dataset.workAction === 'open-item') { // a node panel's "Open work" link: the Work view opens on that piece of work (a new tab, by the link's own address, is left alone)
    if (e.button || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
    e.preventDefault();
    openWork({ select: act.dataset.id });
    return;
  }
  if (act.dataset.workAction === 'review') { reviewSpec(act.dataset.slug, act.dataset.source); return; }
  const node = state.nodes.find((n) => n.id === act.dataset.id);
  if (node && act.dataset.workAction === 'show-on-map') showOnMap(node.id);
}

/** A proposal's Review: the map is the review's (Before, Diff, After lay it over the map), so the view goes back to it and the proposal opens; Approve and Send back are the review's own */
function reviewSpec(slug, source) {
  if (!slug) return;
  const i = inst();
  closeWork();
  i.emit('node:close'); // a proposal shown from the lists has nothing selected to close it
  openProposal(i, slug, source || null).catch(() => {});
}

/** A node of code, on the map: the view goes back to it, the node selected and in view */
function showOnMap(id) {
  closeWork();
  const node = state.nodes.find((n) => n.id === id);
  if (node) selectNode(inst(), node, { frame: true, source: 'link' });
}

// ---------------------------------------------------------------------------
//  Addresses (spec 0012 D8)
// ---------------------------------------------------------------------------

/** Follows `?view=work`, `?pr=`, `?issue=`, `?run=`, `?thread=` and `?spec=`, once; the ones that ask for a node are taken out of the address when followed */
export async function followWorkAddress(search = location.search) {
  const ask = workAddress(search);
  if (!ask) return false;
  if (!offered) { announce(inst(), 'The map of work needs a forge in the config.'); return false; }
  spend();
  try { const as = new URLSearchParams(search).get('as'); if (as === 'graph' || as === 'inbox') work().as = as; } catch { /* the address is a convenience */ }
  return openWork({ ask: ask.kind ? ask : null });
}

/** What an address that asks for work is, for the page to decide whether it is the Work view's (the old Work list's links are `?run=` and `?issue=` too: step 3 of spec 0012 moves them) */
export const asksForWork = (search) => workAddress(search) !== null;

function spend() {
  if (typeof history === 'undefined') return;
  try {
    const params = new URLSearchParams(location.search);
    for (const k of ['pr', 'issue', 'run', 'thread', 'spec']) params.delete(k);
    const query = params.toString();
    history.replaceState(null, '', `${location.pathname}${query ? `?${query}` : ''}${location.hash}`);
  } catch { /* the address is a convenience */ }
}

/** For tests: forget the page this was wired to */
export function resetWorkViewForTests() {
  clearTimeout(timer);
  if (offPaint) offPaint();
  offPaint = null;
  if (badges) badges.destroy();
  badges = null;
  badgeWas = false;
  reading = null;
  drawn = null;
  laneEls = [];
  laneKey = null;
  for (const stop of listening) stop();
  listening = [];
  wired = false;
  offered = false;
  els = null;
  card = null;
  if (inbox) inbox.destroy();
  inbox = null;
  seq++;
  wasOn = false;
}

export { WORK_THEMES };
