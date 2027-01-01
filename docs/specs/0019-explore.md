# Spec 0019: Explore (one question, answered from the code and the map, for agents and people)

Status: **draft** 2027-01-01, waiting for review on the map ([ADR 0010](../adr/0010-cornfield-uses-its-own-gate.md)). Its proposal is [proposals/0019-explore.json](proposals/0019-explore.json). It takes its method from Google's [SpannerCG](https://github.com/cloudspannerecosystem/spannercg) and adds what cornfield already has: the map.

## What the maintainer asked for

Adopt SpannerCG's approach, on top of the visual layer: make AI work on a repo better, with methods like that repo's together with the topology file (maintainer, in chat, 2027-01-01).

This spec reads that as *adopt the method, not the database*. D1 says why, and what choosing the other reading would mean.

## What SpannerCG does

An agent normally finds its way with a chain of searches and file reads. SpannerCG indexes the code first, as symbols and the links between them, and gives the agent one tool, `spannercg_explore`. One call returns the relevant source with line numbers, the call path between the symbols, and the blast radius (what depends on them). It is MIT licensed and derived from [CodeGraph](https://www.npmjs.com/package/@colbymchenry/codegraph).

What its source (0.1.19) shows is worth copying:

- **One tool, not ten.** Its other tools are hidden from agents by default.
- **A capped answer.** About 13,000 to 24,000 characters by repo size, kept under the size at which an agent's host moves a result into a file to be read back.
- **Instructions sent with the tool**, so an agent knows when to reach for it.
- **A limit on calls** by repo size: one for under 500 files.

Google reports up to 50% fewer tokens and up to 65% fewer tool calls in [its own tests](https://cloud.google.com/blog/products/databases/cut-ai-coding-agent-token-costs-with-code-graphs-on-spanner). Those are best cases, and the post says savings vary. Nothing here assumes cornfield will see them; step 2 measures it.

## What stands in the way today

- **The map stops at the file.** It has 344 nodes, and no function is one of them. "What breaks if I change `quote`?" lights the 43 files that import `core/text.js`, when 7 of them use `quote`.
- **No agent can ask it anything.** `topology.json` is about 365 KB. An agent reads all of it, or none.
- **A code graph alone has no intent.** It does not know that an approved proposal is about to change the file, which outside service a module needs, or what a module is for. The map does.

## What was measured

A throwaway prototype, plain JavaScript with no dependencies, over cornfield at `6693dee`. It is not in this pull request.

| | |
|---|---|
| Source files indexed (JavaScript, tests left out) | 279, of which 263 are on the map |
| Top-level symbols, and links between them | 3,972 and 7,116 |
| Time to build the whole index from disk | 165 ms |
| For an average export: files that import its file * | 9.1 |
| For an average export: files that use that export * | 2.0 |

\* Over the 860 exports that another file uses, in files that three or more others import. Static imports only: the code also has 278 `import()` calls, which the prototype did not follow, so both numbers are low.

**Does the map help find the right code?** Each of 102 merged commits was replayed: its title as the question, the existing source files it changed as the answer, the index and `topology.json` taken from the commit before it.

| Ranking | First right file (mean reciprocal rank) | Right files in the top 10 | A right file in the top 5 |
|---|---|---|---|
| Text only | 0.52 | 46% | 74% |
| Text and symbol names | 0.57 | 47% | 75% |
| Text, symbol names and the map | 0.61 | 49% | 74% |

Read plainly:

- Symbols and the map together put the first right file higher than text does (+0.09, 95% interval 0.04 to 0.15).
- The map's own share over symbols (+0.04) is **not proven**: its interval runs from -0.01 to 0.08.
- A right file is in the top 5 no more often than with text alone.

So ranking is not where the map earns its place. What it adds to the *answer* is (D4). A commit title is also a rough stand-in for a real question, and no agent was run: whether an agent spends less is what step 2 finds out.

## Decisions

### D1. The method, not the database

cornfield builds the graph itself, in memory, with no Spanner and no new dependency.

- SpannerCG needs a Cloud Spanner Enterprise instance, or a Spanner Omni container on each machine. That would break "no runtime dependencies" ([ADR 0002](../adr/0002-buildless-one-codebase-two-ways.md)) for an index that takes 165 ms to build.
- Spanner earns its cost when many people ask about many large repos they have not cloned. cornfield serves one repo.
- Built on demand, the index reads the working tree, so uncommitted changes are in it. SpannerCG's shared graph holds the last indexed commit.

Nothing is copied from SpannerCG's code. If a later step does copy some, its licence notice comes with it.

**The other reading:** run SpannerCG itself and have cornfield draw its graph. That brings about 35 languages and many repos at once, for a Google Cloud bill and a service to run. It would be a source plugin, and D2 to D5 would still hold.

### D2. Symbols are an index, never nodes on the map

- `core/code-graph.js` builds symbols (name, file, first and last line, exported or not, doc comment) and links (from, to). It is pure: the files are handed to it by the repo's own reader ([core/repo.js](../../core/repo.js)), which does not follow a link out of the repo.
- `topology.json` does not change shape, and `sync` and `validate` never see a symbol. Four thousand more nodes would bury the map, and every edit would be drift.
- A symbol belongs to the node whose `file` is its file (`nodesForFile`, [core/mentions.js](../../core/mentions.js)).
- **An import is followed, not guessed.** A name a file imports is linked to that export of that file, through re-exports and `import()` with a literal path. A name that resolves to nothing makes no link. An answer never presents a guess as a fact.
- **Functions inside functions count.** Forty-four symbols run past 150 lines and hold 31% of the indexed lines (`createRuns` is 1,578 lines), so one level of nested functions is indexed. Without it, one answer could be one function.
- JavaScript first, TypeScript with it. For Python, Go and Rust an answer has files, the map and text matches, and says that it has no symbols. Reading [SCIP](https://github.com/scip-code/scip) files, as SpannerCG does, is the way to more languages, later.

### D3. One question: `cornfield explore "<question or names>"`

One engine, `core/explore.js`, and one answer whoever asks. The question may be a sentence, symbol names, a path, or a node (`[[core-server-proxy]]`). Two names ask for the path between them.

An answer has five parts, in this order:

1. **On the map**: the nodes it is about, each with what it is for.
2. **The path**: how the symbols reach each other, when they do.
3. **The source**: the symbols' own lines, with line numbers, grouped by file.
4. **What depends on it**: the callers of each symbol, the tests that import it, then the nodes that depend on the node.
5. **What is about to change**: D4.

The whole answer is capped at 18,000 characters under 500 files and 24,000 above. What did not fit is listed by name and never cut in silence. `--json` gives the same answer as data.

### D4. What the map adds that a code graph cannot

- **Open proposals that touch it.** "Spec 0017 changes `server/proxy.js`: a source can reach a keyed service without the browser holding the key." An agent learns this before it edits, not at review.
- **Outside services** the node reaches, and what breaks without them ([cloud](../cloud.md)).
- **Data and flows**: the stores it reads and the flows it is on, where the map has them.
- **What it is for**: the node's description, also used in ranking. The measurement above says to expect little from that, and it costs almost nothing.

### D5. For agents: one MCP tool over the same engine

- `cornfield mcp` serves the tool `cornfield_explore` over stdio, in plain Node with no SDK. It is read only: it writes no file, opens no port and calls no network.
- The index is kept while the process lives, and a file whose time or size changed is read again before each answer.
- Its instructions are short, and do not say what SpannerCG's do ("don't re-verify with grep"). Ours say what the answer does not cover, so an agent knows when to look for itself.
- cornfield still launches nothing ([ADR 0012](../adr/0012-cornfield-asks-runners-act.md)). A runner that wants the tool adds it to its own agent.

### D6. On the map: see what the agent sees

- **Ask, in search.** A search that reads as a question offers **Explore "…"**. The nodes in the answer light up, the path is drawn along the map's lines, and what depends on them has its own, quieter mark.
- **The node panel** gets **Inside**: the file's exported symbols, each with how many files use it. Picking one lights only those files, where today the whole set of importers lights.
- **An answer has an address**, `?explore=<question>`, and the CLI and the tool end with it when cornfield is served. A person can open exactly what the agent was told.
- **Names and lines in the browser, not source.** `GET /api/explore` sits behind the sign-in guard with every other route and answers with nodes, symbols and line numbers. Source stays a link to the forge.

Spec 0018 ([PR 317](https://github.com/popcorn245/CornField/pull/317)) is changing where search lives. Step 3 follows whatever lands, and starts with a mock on real answers.

### D7. It stays only if it helps

Before step 3, the same tasks are run with and without the tool, by the same agent and model: 10 real questions about cornfield and 5 small changes from its history, 3 runs each way. Tokens, tool calls and whether the answer was right are written into this spec, whatever they say.

- **Kept for agents** when it uses at least 15% fewer tokens in the median and is right at least as often.
- **Otherwise** the tool is taken out again. `cornfield explore` and step 3 stand on their own, since they are for people.

The tokens this spends are the maintainer's, so the run waits for a go.

## What gets built, in order

Each step is its own pull request and release.

1. **The engine and the command** (D2 to D4): `core/code-graph.js`, `core/explore.js`, `cornfield explore`, [the sample repo](../../test/fixtures/sample/topology.json) as its fixture, `docs/explore.md`.
2. **The tool, then the test** (D5, D7): `cli/mcp.js`, how to add it to an agent, and the measurement.
3. **On the map** (D6): `server/explore.js`, search, **Inside**, the address, after a mock.

## For the maintainer to settle in review

1. **The method or the database** (D1). Recommended: the method.
2. **The bar in D7** (15% fewer tokens, no less right). Recommended: as written.

## What is not in this spec

- Answers about several repos at once, or about a repo nobody has checked out. That is where a shared store like Spanner starts to make sense.
- The tool over HTTP from a hosted cornfield. It would hand out source, so it needs its own token scope and its own spec.
- Embeddings or any model inside cornfield. The same question always gets the same answer.
- Memory ([spec 0017](0017-memory.md)): what is *known* about the code. This is what the code *is*. An answer could carry both once 0017's joins exist.
