# Spec 0017: Memory (what a project knows, from Cognee, beside the map of what it is)

Status: **draft** 2026-12-03. The eleven questions of [#303](https://github.com/popcorn245/cornfield/issues/303) are answered as recommended (maintainer, in chat, 2026-12-03: "Yes, write the spec"). The spec itself waits for review on the map ([ADR 0010](../adr/0010-cornfield-uses-its-own-gate.md)). Its proposal is [proposals/0017-memory.json](proposals/0017-memory.json).

## What the maintainer asked for

The house maps where things *are*. This maps what is *known*: a memory layer from [Cognee](https://github.com/topoteretes/cognee), drawn beside cornfield's map and tied to the code it is about. Integrate it the way Cognee does ([graph visualization](https://docs.cognee.ai/guides/graph-visualization)), and use it to settle how plugins work in cornfield. [#303](https://github.com/popcorn245/cornfield/issues/303) lists what Cognee exposes and the questions; this spec answers them.

## What stands in the way today

- **A source can only fill four fixed slots** (`live`, `house`, `devices`, `checker`). Nothing lets a plugin add a view of its own.
- **The proxy passes everything and adds nothing.** `proxy: { '/api/': upstream }` sends any method on any path, and only the browser's own `Authorization` rides along. Cognee needs a key the browser must never hold. The same key can also write and forget, so passing every path would break [ADR 0006](../adr/0006-safe-actions-only.md).
- **A proxied page would run as cornfield.** It is served from cornfield's origin. An iframe of Cognee's page would run Cognee's script with the maintainer's session: it could approve a proposal or land a pull request.

What was checked on a real install (Cognee 1.6.11, a dataset of 201 docs): `GET /api/v1/visualize/json` answers a bounded graph of 500 nodes and 768 links (1.5 MB) in about 14 s. `GET /api/v1/visualize` answers Cognee's own page (2.1 MB, its data inside it, with d3 from `d3js.org`) in about 11 s. Both take `query` to seed the graph. Cognee accepts a static API key in the `X-Api-Key` header.

## Decisions

### D1. Plugins: two contracts, one package

Derivers (Node, contract 1) and sources (browser) stay separate contracts, loaded as today. A plugin is a folder or package that may ship either or both, like `plugins/house`. There is no new manifest now; a third-party plugin is found the way a repo-local source is today (`use: './path.js'`). Versioning sources like `contract: 1` waits until a second outside plugin exists. *(Questions 1 and 10.)*

### D2. A source may add a view

`create(options)` may also return `view`: `{ id, label, title, element(doc) → HTMLElement, show(ctx), hide() }`. Its button sits in the header beside Map, Flow, House and Work, only when the source loaded. `ctx` carries the selected node (`id`, `label`, `file`), so a view can open on what is picked. The element is a web component (`<cf-memory-view>`), so another app can take it ([spec 0011](0011-cornfield-in-another-app.md)). There is no fifth fixed slot. Any key under `sources` may now be named (`memory: { use: 'memory' }`); only `live`, `house`, `devices` and `checker` keep their old meanings. *(Questions 2 and 11.)*

### D3. One failure card for every plugin

A view whose source did not load, or whose `show` throws or rejects, shows the same card in its place: the plugin's name, "is not available", and the reason in plain words (the hint the source gave, else the console's). The map and every other view keep working. The live layer's chip stays as it is; it is a layer, not a view. *(Question 8.)*

### D4. The proxy, narrowed and keyed

A `proxy` entry may be an object as well as a string:

```js
proxy: {
  '/api/': 'http://127.0.0.1:3245',                       // as today
  '/memory/': {
    to: 'http://memory.internal:8000/api/v1/visualize/',  // the prefix is replaced by this path
    methods: ['GET'],                                       // anything else is a 405 (default for the object form)
    headers: { 'X-Api-Key': { env: 'COGNEE_API_KEY' } },    // added by the server, from its environment
    page: { scripts: ['https://d3js.org'] },                // a proxied HTML page runs sandboxed (below)
  },
},
```

- **The path is mapped, never widened.** `/memory/json?…` goes to `…/api/v1/visualize/json?…`. A path that tries to escape (`..`, an encoded slash or backslash) is a 400. Only routes under `to`'s path can be reached, so Cognee's `remember`, `forget` and `cognify` cannot be.
- **The key is the server's.** A header value is `{ env: 'NAME' }`, read from the server's environment when the request is made. It is never in the config, never sent to the browser, and never logged. A name missing from the environment makes the route a 503 with a JSON reason ("COGNEE_API_KEY is not set"). The browser's own `Authorization` and cornfield's cookies are dropped on a keyed route, so the upstream sees one caller.
- **A proxied page cannot act as cornfield.** Every `text/html` answer on an object-form route gets cornfield's own `Content-Security-Policy`: `sandbox allow-scripts` (an opaque origin, so no cookies and no same-origin calls), `default-src 'none'`, inline script and style, script from `page.scripts` only, `img-src data:`, `frame-ancestors 'self'`. `page.scripts` takes https origins and nothing else. The iframe that shows it carries `sandbox="allow-scripts"` too.
- `validate` checks the object form the way it checks the string form today (core/config.js). [ADR 0006](../adr/0006-safe-actions-only.md) holds: a keyed route that allows more than `GET` and `HEAD` is refused unless the entry says `unsafe: true`, which cornfield's own docs never use.

*(Questions 5 and 6.)*

### D5. The memory source (`plugins/memory`)

A built-in source like `house`, generic over any Cognee: `sources: { memory: { use: 'memory', options: { base: '/memory/', dataset: '<dataset id>', title: 'Memory' } } }`. The dataset is the repo's fact, so it is in its config: one dataset per repo, and every signed-in maintainer sees the same one, read only. It gives a `view` (D2) and nothing else in step 1. *(Question 6.)*

### D6. Memory never enters `topology.json`

A memory changes without a commit, so a deriver never writes one, and `validate` never sees one. A memory that is stable enough to be on the map (an ADR's decision) is already there as its document, through the `docs` deriver. *(Question 3.)*

### D7. First Cognee's own page, then cornfield's own drawing

- **Step 1, embed.** The Memory view is an iframe of `<base>?dataset_id=…&query=<the selected node's label>`, so it opens on what is remembered about the node picked on the map, with Cognee's Graph, Schema, Memory and Semantic tabs as Cognee draws them. With nothing selected it opens on Cognee's own seeds (the best-connected nodes). A **Refresh** button loads it again. The node panel gets one line, **Open in Memory**, when the view is offered.
- **Step 2, mirror.** The view draws `GET <base>json` with cornfield's own renderer, in cornfield's theme. A memory node joins a map node when its text names one (`[[node-id]]`, as in threads), when its name is a repo path that a node has as `file`, or when it matches a node's label as the config's `match` says (`exact` by default, `off` to turn it off). The node panel gets a **Remembered** section: the joined memories and the chunks they came from. A memory with no join is drawn but not tied to the map. Then the view drops the iframe, and `page.scripts` with it.

Whether memory is also a layer over the map (halos on nodes that something is remembered about) is left for after step 2, once the joins are seen on real data. *(Questions 4 and 7.)*

### D8. Pull first, push with the mirror

Step 1 has Refresh and no push. Step 2 follows Cognee's `WS /subscribe/{dataset_id}` for `graph_grew`, which needs the proxy to carry a WebSocket upgrade on an object-form route (`ws: true`, same path rules and headers). Until then the source contract stays pull-only. *(Question 9.)*

## Scenarios

The proposal walks two: a maintainer opens Memory on a node (step 1), and the key never reaches the browser (D4).

## What gets built, in order

Each step is its own pull request and release; cornfield keeps working after each.

1. **The proxy's object form** (D4): `server/proxy.js` and `core/config.js`, the env headers, the path map, the method allowlist, the page CSP, `validate`, tests (an escaping path, a missing env name, a POST, an HTML answer's CSP), [config.md](../config.md).
2. **Views from sources** (D2, D3): `explorer/plugins.js` takes `view`, the header button, the failure card, any source key, tests.
3. **The memory source, embedded** (D5, D7 step 1): `plugins/memory/browser.js`, the iframe, Refresh, Open in Memory, docs (`docs/memory.md`), the sample repo given a fake memory upstream for the tests.
4. **The mirror** (D7 step 2, D8): its own spec PR once 1 to 3 are in use, since the joins are the part to see on real data first.

## What is not in this spec

- Writing to Cognee from cornfield (`remember`, `forget`, `cognify`): never ([ADR 0006](../adr/0006-safe-actions-only.md)).
- Signing in to Cognee per maintainer. One key per cornfield, one dataset per repo.
- Running Cognee or making it reachable from cornfield's server: that is the project's own setup.
- Cognee's multi-dataset views (`/brains`, `/multi`).
