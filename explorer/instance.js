/**
 * @module explorer/instance
 *
 * The engine as something a page can make more than one of (spec 0011 D2). `createInstance` returns the object that holds what
 * `state.js` held when the explorer was one program per document, and the things a piece of the explorer may reach:
 *
 *   inst.root       where the instance's elements are: a Document (cornfield's page), or an element or shadow root (a component); `attach(root)` moves it
 *                   to the shadow root of the one piece that draws the map when the instance belongs to a scope (pieces/scope.js)
 *   inst.state      the explorer's state (instance-state.js): the topology, the layers, the camera, the selection, the view
 *   inst.base       the address of the cornfield server the instance talks to ('' = the page's own origin)
 *   inst.fetch      `fetch` bound to that base; inst.url(path) is a served path made absolute against it
 *   inst.strings    the words the host overrides (key -> text), read with engine/strings.js `t(inst, key)`: two instances speak in two voices
 *   inst.touchScene / onSceneTouch   a change the picture is built from, and who follows it
 *   inst.on / emit  what a piece tells its neighbours, per instance: `emit(name, detail)` calls every `on(name, fn)`, and `on` returns how to stop.
 *   inst.ask        what a piece asks of a neighbour that may or may not be there: the first answer other than `undefined` from the
 *                   handlers of `on(name, ...)`, else `undefined`. A piece that finds no answer does without (the Work list is not part of every page)
 *   inst.setSelection(node, edge, { source, quiet })   the one way the converted pieces change what is selected (explorer/engine/selection.js);
 *                   returns the change, whose `announce()` says it when `quiet` held it back (the caller touches the scene first)
 *   inst.offline()  whether the browser has no network; inst.onNetwork(fn(offline)), inst.onWindowFocus(fn), inst.onPageHide(fn), inst.onPageShow(fn), inst.onResize(fn), inst.onHide(fn): the few window facts the review needs;
 *                   inst.onPageFocus(fn(event)): a focus anywhere in the page, outside the root too (a modal dialog's trap in a host's page)
 *   inst.active()   the element that has the focus inside the root's tree (a shadow root's own, not the host), or inside any root that joined
 *   inst.extraRoots  the other roots that belong to the instance (a leaf piece's own shadow root, in a scope), joined by engine/roots.js `joinRoot`: `active` looks in them too.
 *                   `inst.el` still looks in the primary root only: a piece owns its elements, and a neighbour reaches it by an event or an `ask`
 *   inst.el         an element of the instance by id, found inside its root and never by document id
 *   inst.listen     a listener that `destroy()` removes; inst.own: any other clean-up `destroy()` runs; inst.release(fn): takes one back that its owner ran itself
 *   inst.slot       what a module keeps for this instance (its map style), made on first use
 *   inst.map        the map (engine/render.js createMap sets it)
 *   inst.destroy()  runs every clean-up, so nothing the instance set up outlives it
 *
 * The events of an instance (name: detail). Every one is per instance; a name that is not listed here is not part of the contract.
 *
 *   What happened (`on` them):
 *   selection       { node, edge, previous: { node, edge }, source }  THE selection changed: another node (by id), another edge, or none. `source` says
 *                   who: 'tap' (the map or the panel's Close), 'keyboard', 'search', 'link' (a link or a list row in the panel), 'api' (a program calling
 *                   engine/selection.js), or 'state' (an assignment to `state.selectedNode` or `state.selectedEdge`: an edge picked on the map is one).
 *                   `node: null` is a clear. Said once per change, in order, and `previous` is what the listeners last heard: not when the same node
 *                   is chosen again or nothing was selected and nothing is; a change a listener makes while it is said is said after every
 *                   listener has heard the first
 *   scene           (none)  touchScene(): what the picture is built from changed (`onSceneTouch`)
 *   layers          (none)  a layer went on or off, or the layers were set (engine/layers.js): live.js starts or stops the live layer, a search moves its matches
 *   search          { query, current }  the search's query or its current match changed (pieces/search.js)
 *   node:painted    { node }  the node panel was filled for this node (pieces/node-panel.js); the Work piece draws a piece of work's actions into it, or lets go of what it held
 *   proposal        { change: 'opened' | 'view' | 'closed', slug, source, pinSource, view, proposal }  the open proposal changed (engine/proposal.js; the page writes the address from it)
 *   proposal:draw   { open }  the bar and the review column draw again; proposal:bar { open }: they have, so what sits on the bar draws again
 *   proposal:mark   { applied, effective, proposal }  before the map is laid out (the what-if editor marks its edits)
 *   proposal:message { text, isError, ways }  one line in the bar in place of a proposal; proposal:listing: the list the server gave was read
 *   proposal:failed { slug, source, status, notFound, message }  a proposal asked for by name did not open (once, with the words the bar says)
 *   proposal:pull-head sha  the open proposal's PR was read; proposal:waiting { run, key }: a run waits on it (the bar's waiting line); proposal:waiting-reset
 *   scenario:player { id, index, total, done, playing, checks } | null  the scenario player moved, or closed (engine/player.js)
 *   changes:paint   (none)  the review column's lists were drawn again; changes:peek text: its count line, for a phone's peek
 *   decision        { outcome: 'approved' | 'notes', review, slug, source, open }  the server took the review, after it answered (pieces/decision.js);
 *                   `open`: false when another proposal was opened, or this one closed, while it was sent
 *   auth            { status: 401 | 403, during: 'proposal' | 'facts' | 'review' | 'send' | 'landing' }  sign-in is needed: a read or the press was refused
 *   source          { state, … }  where a scope's or a map's load from a cornfield server is (engine/source.js lists the states: loading, ready, sign-in,
 *                   not-allowed, offline, server, address, version); pieces/status.js shows it and pieces/scope.js turns it into `cornAuth` and `cornError`
 *   theme           { state: 'loading' | 'ready' | 'failed' | 'none' }  the server's theme sheet (engine/theme-sheet.js, with `use-theme`; 'none': taken back out): the map reads its tokens again
 *   scope:theme     (none)  the scope's `theme` (light, dark, auto) or the mode it follows changed: the map draws again (pieces/scope.js)
 *   piece:refused   { piece, reason, message, host }  a piece that cannot have this instance (a second map in a scope); the scope says it as `cornError`
 *                   and tells `host` to ask again when the root is free
 *   attach:released (none)  the piece that had the instance's root (`attach`) gave it back
 *   work:waiting    { total }  what waits on the maintainer changed (specs to decide plus runs that need an answer; pieces/work.js): the page puts the number before its title
 *   work:available  { on }  the Work piece started (a forge in the config and somebody signed in), or ended: the Work view's List toggle shows, and the account menu's Proposals entry is only for a cornfield without it
 *   runs:map        { active }  runs are on the map, or none is (pieces/work.js, runs-map.js): the Layers menu shows its legend while there are
 *   thread:open     { number }  a thread listed in the node panel was chosen; thread:start { node, title?, text? }: "Start a thread about this", or about a word with its title and a line of text (pieces/node-panel.js; the Work list opens the thread, or its New idea form)
 *   announce        text  what a screen reader is told (engine/keyboard.js `announce`; the piece that owns a live region writes it: `announce:write`)
 *   root:changed    (none)  the primary root moved (`attach`) or a root joined or left (engine/roots.js): what listens on every root puts itself right
 *   map:ready       (none)  the map piece is mounted and has its topology (pieces/map.js); map:gone: it ended. The pieces around it (pieces/around.js) mount and unmount with it
 *   map:topology    (none)  the map piece installed a base map (a topology the host handed in, or the server's); map:canvas: its canvas was replaced (another renderer). What holds a
 *                   proposal over the map (pieces/scope-proposal.js) lays it over the new base, and binds the new canvas
 *   search:status   text  what the search's own live region says (engine/search-status.js; pieces/search.js writes it)
 *
 *   What a piece is asked to do (`emit`ted to it):
 *   node:show-edge  { edge }  show this edge in the panel (engine/proposal.js `showEdge`)
 *   changes:show    'changes' | 'scenarios'  the review column shows that section; proposal:focus-title: the focus goes to the proposal's name
 *   whatif:clear    (none)  the edits went with a note; mockups:refresh: an approval covers the screens as they are now; whatif:edits-changed: the edits changed
 *   node:show       { node, frame }  show this node in the panel (engine/selection.js `selectNode`, once the scene is up to date); node:close: close it;
 *                   node:focus: the focus goes into the open panel (Enter on the map)
 *   layers:redraw   (none)  draw the Layers menu again (engine/layers.js: a layer, the nodes or a review changed)
 *   theme           (none)  light or dark changed: the Layers menu draws its dots again (the host says so; theme.js does on the page)
 *   view            view    the view changed ('orbit', 'dataflow', 'house'): the Layers chip dims while the data-flow view is on (view.js on the page)
 *
 *   What a piece asks of a neighbour that may not be there (`ask`: the first answer that is not `undefined`; nobody answering is a no):
 *   announce:write  text  -> true when a live region of a piece took it (the map's `#map-announcer`); announce:fallback text -> true: a piece that stands without a map has one
 *   panel:present   (none)  -> true: a node panel is part of this instance (the map says "Panel closed" and not "Selection cleared"); panel:covers (none) -> { right: px } the part of the map
 *                   an open slide-over panel covers, else nothing; layers:present (none) -> true: a Layers menu is part of the instance
 *   search:active   (none)  is a search with matches on? -> boolean (the map's N and P step through its matches then)
 *   search:step     by      step to the next (+1) or previous (-1) match -> boolean, whether there was one
 *   live:section    node    the live layer's block for the node panel -> HTML, put in the panel as it is: whoever answers escapes what it shows
 *                           (live.js does); live:hydrate (emit) el: its photos
 *   forge:can-start (none)  can a run be started from here? -> boolean; forge:start (emit) { slug, returnTo }: open the Start dialog
 *   scenario:clear  (none)  (emit) a selection ends a playing scenario
 *   proposal:effective  proposal -> proposal  the proposal the map is drawn from (the what-if editor's, with its edits in); proposal:before-close -> false keeps it open
 *   proposal:specs-list (none) -> false  there is no list of specs to open here (the review in another app): a bad link's ways leave the button out
 *   proposal:covers (none) -> { bottom }, changes:covers (none) -> { right }, player:covers (none) -> { top }  where the proposal bar, the review column and the scenario player lie over the map, in
 *                   client px (engine/map-rect.js): the map frames into what is left. A piece in a box of its own lies over nothing and answers none. popup:open (none) -> true:
 *                   a menu that has its own Escape is open (the Layers menu, the bar's ⋯ menu: the player's Escape leaves it alone)
 *   proposal:seat-column { column, phone } -> true  the bar seats the review column: under it, or in its body on a phone (pieces/proposal.js); proposal:bar-bottom (none) -> px,
 *                   how far down the bar reaches, and proposal:bar-resize (emit): the bar's height changed, so the column starts under it again
 *   player:seat     bar -> true  the dock's owner (engine/sheets.js) seats the scenario player's bar as a sheet above the node panel's
 *   threads:index   nodeId -> { threads: thread[] | null, forge: string, start: true } | undefined  the Work list's list of the threads that mention a node, for the node panel's "Threads"; `threads` is null until the list was read; no answer: no Threads section
 *   threads:ensure  (none)  (emit) the node panel was filled: the Work list reads the threads list once; threads:changed: it was read, or the map changed, so the node panel draws "Threads" again
 *   history:section node -> HTML | undefined  (ask, answered by history.js when the config says `history: true`) the node panel's History section (spec 0014 D2); history:pick spec | null
 *                   (emit): light what a spec's commits reached; history:all (emit): list every commit; history:changed (emit): the panel draws History again
 *   words:pick      ids | id | null  (emit, heard by words.js) pick words, the rest dims (spec 0013 D3); words:changed (emit): the glossary, the pick or whether the
 *                   dictionary is open changed; words:dictionary open? (emit): open or close the dictionary; words:find query -> [{ id, name, count }] (ask): the words a search finds;
 *                   words:section node -> HTML | undefined (ask): the node panel's Words section; words:draft { node, word, used } -> { title, text } (ask): what Start a
 *                   thread about this word fills the New idea form with
 *   work:list       { open }  the Work list opened or closed (pieces/work-list.js)
 *   work:pick       { kind, key } -> true  (ask, answered by the Work view: explorer/work-view.js) select the node of that piece of work (`pull`, `issue`, `thread`, `run`, `deploy`, `proposal`, and its number, id or slug) on the map; no answer: the Work piece shows it in the node panel alone, as it shows work older than the graph's 14 days
 *   work:panel      node -> { replace, badge, title, html } | undefined  (ask, answered by the Work view) what the node panel shows for a piece of work or, in the Work view, a node of code; the html holds `forge-detail`, where the Work piece draws the actions
 *   work:changed    (none)  (emit) the work changed (the Work layer came on or went off, or the graph was read again): the open node panel asks `work:panel` again for its node of code and draws that section again
 *   node:words      node -> string | undefined  (ask, answered by the Work view) what the keyboard adds to its words on landing on a node: the Work layer's ", 2 open: PR #27, Issue #14"
 *   node:back       (none) -> (() => boolean) | undefined  (ask, answered by the Work list) the node panel is about to close: what gives the focus back to the row of the open list that chose what it shows (true when it did); else the map has it
 *   work:on         (none) -> boolean  whether the Work piece has started (a piece mounted after it asks rather than waits for `work:available`)
 *   work:answer     { run }  (emit) "Answer" on the proposal bar's line: the run is shown in the node panel, its reply field focused
 *   work:open-specs (none) -> true  the Work list opened on Specs for a bad link's way on; map:set { nodes, edges } -> true  the page (or the review, or a scope's map: pieces/map.js) laid the map out from these
 *   changes:opened-line title -> string, changes:played-line -> string  what the review column says of an opening, and how many scenarios were played
 *   whatif:edits -> edits[], whatif:form -> { name } | null, whatif:describe -> string[]  what the decision asks of the what-if editor
 *
 *   What input.js asks of the page (requests, not news of a change; the page decides what each means):
 *   select          node    a tap on a node; `background`: a tap on the bare map; `grab`: a hand took the camera
 *
 * A module that is "on the instance" takes `inst` and reads nothing global: no shared state, no `document.getElementById`, no
 * listener on `document` or `window`, no `location`, no `history`, no fetch of a literal path (test/explorer/instance-tripwires.test.js).
 * Light and dark, and the viewer's reduced-motion setting, are read through the instance too (`inst.tokenReader()`, `inst.reducedMotion`).
 */

import { createState } from './instance-state.js';

const ABSOLUTE = /^(?:[a-z][a-z0-9+.-]*:|\/\/)/i;

/**
 * @param {object} [opts]
 * @param {Document|Element|ShadowRoot|null} [opts.root] where the instance's elements are; null for an instance with no page (a test, a worker)
 * @param {string} [opts.base] the cornfield server's address; '' is the document's own origin
 * @param {typeof fetch} [opts.fetch] default: the global `fetch`, looked up at each call
 * @param {Record<string, string>} [opts.strings] the host's own words
 * @param {object} [opts.state] a state object to adopt instead of a new one (state.js hands the page's to the page instance)
 */
export function createInstance({ root: rootOpt = null, base = '', fetch: fetchOpt, strings = {}, state } = {}) {
  let root = rootOpt;
  const doc = root ? (root.nodeType === 9 ? /** @type {Document} */ (root) : root.ownerDocument) : null;
  const win = doc ? doc.defaultView : null;
  const events = new Map();
  const cleanups = [];
  const slots = new Map();
  let destroyed = false;
  const fetchImpl = fetchOpt;
  const initialRoot = root;
  let attached = null;
  const joined = new Set();

  const on = (name, fn) => {
    let set = events.get(name);
    if (!set) events.set(name, (set = new Set()));
    set.add(fn);
    return () => set.delete(fn);
  };

  /**
   * A served path made absolute against the base; anything already absolute (or no base) is returned as it was. A base with a path
   * (`https://example.com/cornfield`, a server behind a proxy's prefix) keeps it: `/topology.json` is `https://example.com/cornfield/topology.json`.
   */
  const url = (path) => {
    const p = String(path);
    if (!base || ABSOLUTE.test(p)) return p;
    const at = new URL(base);
    const prefix = at.pathname.replace(/\/+$/, '');
    return new URL(prefix && p.startsWith('/') ? prefix + p : p, at).href;
  };

  /** The element whose computed style holds the tokens: the document's own for a page, else the root itself (a shadow root's host) */
  const tokenElement = () => {
    if (!root) return null;
    if (root.nodeType === 9) return /** @type {Document} */ (root).documentElement;
    return root.nodeType === 11 ? /** @type {ShadowRoot} */ (root).host : /** @type {Element} */ (root);
  };

  // What is selected: a node and an edge, kept behind accessors on the state so that every way of changing them, an assignment included, is heard
  const theState = state || createState();
  let selNode = theState.selectedNode || null;
  let selEdge = theState.selectedEdge || null;
  // The `selection` event says each change once, against what its listeners last heard (`heard`), in order: a change made while it is
  // being said (a listener that selects) is said after every listener has heard the first, and a quiet change a later one overtook says nothing
  let heard = { node: selNode, edge: selEdge };
  const queue = [];
  let saying = false;
  const differs = (a, b) => (a.node ? a.node.id : null) !== (b.node ? b.node.id : null) || a.edge !== b.edge;
  const say = (source) => {
    queue.push(source);
    if (saying) return;
    saying = true;
    try {
      while (queue.length) {
        const why = queue.shift();
        const now = { node: selNode, edge: selEdge };
        if (destroyed || !differs(heard, now)) continue;
        const previous = heard;
        heard = now;
        inst.emit('selection', { ...now, previous, source: why });
      }
    } finally { saying = false; }
  };
  const commit = (nextNode, nextEdge, source, quiet) => {
    const previous = { node: selNode, edge: selEdge };
    selNode = nextNode || null;
    selEdge = nextEdge || null;
    const changed = differs(previous, { node: selNode, edge: selEdge });
    let said = false;
    const announce = () => { if (said) return; said = true; if (changed) say(source); };
    if (!quiet) announce();
    return { changed, previous, announce };
  };
  Object.defineProperty(theState, 'selectedNode', { enumerable: true, configurable: true, get: () => selNode, set: (v) => { commit(v, selEdge, 'state', false); } });
  Object.defineProperty(theState, 'selectedEdge', { enumerable: true, configurable: true, get: () => selEdge, set: (v) => { commit(selNode, v, 'state', false); } });

  /** The focused element of one tree: a Document's or a shadow root's `activeElement`; for an element, the tree it sits in, when the focus is inside it */
  const activeIn = (r) => {
    if (r.nodeType === 11) {
      // A shadow root's own focus: asked of the root itself, which also answers inside a host's closed shadow root, where a walk from the document cannot
      // look in. Where asking throws (happy-dom, while the focus is in another shadow root), it is found from the document down through the open roots
      let own;
      try { own = r.activeElement; } catch { own = undefined; }
      if (own !== undefined) return own && own.getRootNode && own.getRootNode() === r ? own : null;
      let el = doc.activeElement;
      while (el && el.shadowRoot && el.shadowRoot.activeElement) el = el.shadowRoot.activeElement;
      return el && el.getRootNode && el.getRootNode() === r ? el : null;
    }
    if (r.nodeType !== 1) return r.activeElement || null;
    const tree = typeof r.getRootNode === 'function' ? r.getRootNode() : doc;
    const focused = tree && tree.activeElement !== undefined ? tree.activeElement : doc.activeElement;
    return focused && r.contains(focused) ? focused : null;
  };

  const inst = {
    root,
    doc,
    win,
    base,
    /** The host's own words (key -> text); nothing on the map reads them yet (the pieces of step 4 will) */
    strings: { ...strings },
    state: theState,

    url,
    fetch(input, init) {
      const f = fetchImpl || globalThis.fetch;
      return f(typeof input === 'string' ? url(input) : input, init);
    },

    // -- what changed -----------------------------------------------------------------------------------------------------------
    /** Call after changing anything a picture is built from: the topology or its layout, the layers, the selection, the search, the view, a playing scenario, a proposal. Not for the camera, and not for time. */
    touchScene() {
      inst.state.sceneVersion++;
      const set = events.get('scene');
      if (set) set.forEach((fn) => fn());
    },
    /** Calls `fn` after every touchScene(): for UI that follows what the scene is built from. Returns how to stop. */
    onSceneTouch: (fn) => on('scene', fn),
    on,
    emit(name, detail) {
      const set = events.get(name);
      if (set) [...set].forEach((fn) => fn(detail));
    },
    ask(name, detail) {
      const set = events.get(name);
      if (!set) return undefined;
      for (const fn of [...set]) {
        const answer = fn(detail);
        if (answer !== undefined) return answer;
      }
      return undefined;
    },
    /**
     * Sets what is selected (a node, an edge, or neither). Fires `selection` once if the node (by id) or the edge changed, unless `quiet`:
     * then the returned change's `announce()` says it later. Plain assignments to `state.selectedNode` / `state.selectedEdge` fire it too.
     */
    setSelection: (node, edge = null, { source = 'api', quiet = false } = {}) => commit(node, edge, source, quiet),

    // -- the instance's own elements ----------------------------------------------------------------------------------------------
    /** The element with this id inside the root, or null (ids are only unique inside one root) */
    el: (id) => (root ? root.querySelector(`[id="${String(id).replace(/["\\]/g, '\\$&')}"]`) : null),
    /**
     * Where the instance's elements are, once a piece has put them somewhere of its own: a scope (pieces/scope.js) makes the instance over its own
     * element before any piece exists, and the one piece that draws the map attaches its shadow root, so `el`, `active` and the tokens are read
     * there. One root at a time: a second attach throws (the engine holds one map per instance); the release gives back the root it had.
     * @param {Document|Element|ShadowRoot} next
     * @returns {() => void} release
     */
    attach(next) {
      if (attached) throw new Error('This instance already has a map');
      attached = next;
      root = next;
      inst.root = next;
      inst.emit('root:changed');
      const release = () => {
        if (attached !== next) return;
        attached = null;
        root = initialRoot;
        inst.root = initialRoot;
        inst.emit('root:changed');
        inst.release(release);
        if (!destroyed) inst.emit('attach:released'); // a piece that was refused (a second map in a scope) may have it now
      };
      cleanups.push(release);
      return release;
    },
    /** The element with the focus in the root's own tree, or in a root that joined: a Document's or a shadow root's `activeElement`, or the document's when it is inside the root; else null */
    active: () => {
      if (!doc) return null;
      for (const r of [root, ...joined]) {
        const found = r && activeIn(r);
        if (found) return found;
      }
      return null;
    },
    extraRoots: joined,

    // -- what the viewer prefers --------------------------------------------------------------------------------------------------
    /** A reader of the computed custom properties at the root (`(name) => value`), or null where there is no page */
    tokenReader() {
      const el = tokenElement();
      if (!el || !win || !win.getComputedStyle) return null;
      const style = win.getComputedStyle(el);
      return (name) => style.getPropertyValue(name);
    },
    /** The element tokens are read from (attributes on it, `data-theme`, say, change them) */
    tokenElement,
    /** prefers-reduced-motion, as it was when the instance was made */
    reducedMotion: !!(win && win.matchMedia && win.matchMedia('(prefers-reduced-motion: reduce)').matches),
    /** The device pixel ratio now */
    dpr: () => (win && win.devicePixelRatio) || 1,
    /** Whether the tab is hidden */
    hidden: () => !!(doc && (doc.hidden || doc.visibilityState === 'hidden')),
    /** Calls `fn` when the tab is shown again; the one document-level fact an instance needs. Removed by destroy(). */
    onShown(fn) {
      if (!doc) return () => {};
      return inst.listen(doc, 'visibilitychange', () => { if (!inst.hidden()) fn(); });
    },
    /** Whether the browser says it has no network (`navigator.onLine === false`) */
    offline: () => !!(win && win.navigator && win.navigator.onLine === false),
    /** Calls `fn(offline)` when the browser goes offline (true) or comes back (false). Removed by destroy(). */
    onNetwork(fn) {
      if (!win) return () => {};
      const offs = [inst.listen(win, 'offline', () => fn(true)), inst.listen(win, 'online', () => fn(false))];
      return () => offs.forEach((off) => off());
    },
    /** Calls `fn()` when the window gets the focus again. Removed by destroy(). */
    onWindowFocus: (fn) => (win ? inst.listen(win, 'focus', () => fn()) : () => {}),
    /** Calls `fn()` when the page is going away (a tab closed, a reload). Removed by destroy(). */
    onPageHide: (fn) => (win ? inst.listen(win, 'pagehide', () => fn()) : () => {}),
    /** Calls `fn()` when the window is resized. Removed by destroy(). */
    onResize: (fn) => (win ? inst.listen(win, 'resize', () => fn()) : () => {}),
    /** Calls `fn()` when the page is shown again, or comes back from the back-forward cache. Removed by destroy(). */
    onPageShow: (fn) => (win ? inst.listen(win, 'pageshow', () => fn()) : () => {}),
    /** Calls `fn(event)` for every focus that lands in the page, outside the root as well (which the root's own `focusin` never hears). Removed by destroy(). */
    onPageFocus: (fn) => (doc ? inst.listen(doc, 'focusin', (e) => fn(e)) : () => {}),
    /** Calls `fn()` when the tab is hidden. Removed by destroy(). */
    onHide(fn) {
      if (!doc) return () => {};
      return inst.listen(doc, 'visibilitychange', () => { if (inst.hidden()) fn(); });
    },
    /** A small key-value store (the browser's localStorage, which may be blocked): what a viewer's own choices are kept in */
    store: {
      get(key) { try { return win && win.localStorage ? win.localStorage.getItem(key) : null; } catch { return null; } },
      set(key, value) { try { if (win && win.localStorage) win.localStorage.setItem(key, value); } catch { /* blocked: holds for this visit */ } },
      remove(key) { try { if (win && win.localStorage) win.localStorage.removeItem(key); } catch { /* nothing to clear */ } },
    },

    // -- an end to everything -----------------------------------------------------------------------------------------------------
    /** Adds `listener` to `target`; destroy() removes it. Returns how to remove it now. */
    listen(target, type, listener, options) {
      target.addEventListener(type, listener, options);
      const off = () => {
        target.removeEventListener(type, listener, options);
        inst.release(off);
      };
      cleanups.push(off);
      return off;
    },
    /** Runs `fn` when the instance is destroyed (an observer's disconnect, a timer's clear, a renderer's release); returns `fn` */
    own(fn) {
      cleanups.push(fn);
      return fn;
    },
    /** Takes back a clean-up given to `own` (or the one `listen` returned) that its owner has run itself: a piece that ends before the instance does */
    release(fn) {
      const at = cleanups.lastIndexOf(fn);
      if (at >= 0) cleanups.splice(at, 1);
    },
    /** What a module keeps for this instance: `make(inst)` the first time, the same value after */
    slot(key, make) {
      if (!slots.has(key)) slots.set(key, make(inst));
      return slots.get(key);
    },
    /** Whether `destroy()` has run: an answer that arrives after it (a fetch in flight) is not wanted */
    get ended() { return destroyed; },
    /** Removes every listener, observer and timer the instance's modules set up and releases the renderer's GPU context. Safe to call twice. */
    destroy() {
      if (destroyed) return;
      destroyed = true;
      while (cleanups.length) {
        try { cleanups.pop()(); } catch (err) { console.error('An instance clean-up failed', err); }
      }
      events.clear();
      slots.clear();
    },

    // -- the map as the state holds it ----------------------------------------------------------------------------------------------
    /** The edges the current view draws and the selection walks */
    viewEdges: () => (inst.state.view === 'dataflow' && inst.state.flow ? inst.state.flow.edges : inst.state.edges),
  };
  return inst;
}
