# Spec 0018: One dock (the top bar goes; zoom, search and the review each get one place)

Status: **proposed**. It answers [issue #308](https://github.com/popcorn245/CornField/issues/308) with the scope the maintainer agreed in chat on 2026-12-23. Its proposal is [proposals/0018-one-dock.json](proposals/0018-one-dock.json), with eight stills of the mock in [proposals/0018-one-dock/](proposals/0018-one-dock/). The mock's names, numbers and people are made up. Its colours are cornfield's own tokens and those of the retro test theme (`test/fixtures/themes/retro/theme.css`), unchanged.

It changes four earlier decisions, each in one place:

| Earlier decision | What changes |
|---|---|
| [Spec 0012](0012-work-as-a-view.md) D1: Fit is the last button of the view switch | Fit joins the zoom capsule (D1) |
| [Spec 0015](0015-a-quieter-work-view.md) D5: a view's own controls sit in the header | They sit in the view, since there is no header (D3) |
| [Spec 0008](0008-reading-a-big-map.md) D4: search is a field in the header | On cornfield's page the field and its list move into the palette (D4) |
| [Spec 0006](0006-scenarios-and-personas.md) D1: the review column docks on the left | It docks on the right, in the node panel's place, as one of three tabs (D6) |

## What the maintainer asked for

Issue #308 asks for one modern cockpit from 1440 px down to a phone: a floating bottom dock, one Zoom and Fit capsule, `⌘K`, a simpler proposal review, the Words layer, and a Work graph that is always live.

Two parts of the issue are not in this spec:

- **The always-live graph.** Shown both layouts side by side, the maintainer chose "Only what's nearby" (2026-12-23). Work keeps opening on the Inbox, with **Around it** in the middle, as [spec 0016](0016-work-inbox.md) built it. The whole graph stays one press of **Graph**, or `G`, away.
- **Building Words.** [Spec 0013](0013-words.md) is built. This spec only gives the Dictionary its place in the new layout.

## What stands in the way today

- **The header holds everything, so it runs out of room.** The brand, five view buttons, the view's own controls, Layers, the live chip, search and the account share one row. `header-fit.js` exists to hide the wordmark and draw a fade when they do not fit.
- **There is no zoom control to press.** The zoom buttons went in CF-41. Pinch, the wheel and `+` / `-` still zoom, but none of them is on the screen, and nothing says the zoom level.
- **Search finds nodes, not places to go.** Opening a pull request, a word or another view each has its own route.
- **A review uses both sides of the map.** The review column is on the left and the node panel is on the right. At 1024 px, with both open, the map between them is narrow.

## Decisions

### D1. One capsule for zoom and Fit

- `[ − | 100% | + | Fit ]`, at the top right of the free map: the part no panel covers. It is there in Map, Flow, House, Graph and a review.
- The percentage is the camera's zoom, in tabular figures. Pressing it goes to 100%, around the middle of the free map.
- `+`, `-` and `0` keep their meaning (`0` is Fit). The wheel and pinch are unchanged.
- On a phone it is 44 px high. In Graph on a phone the percentage is left out, for room.
- The Fit button leaves the view switch.

### D2. The top bar goes; one dock takes its place

- The dock floats at the bottom, in the middle of the free map: the brand's logo · **Work** (with its badge) · **Map** · **Flow** · **House** | **Layers** · **Search** `⌘K` · the account.
- Buttons that are hidden today stay hidden: Work without a forge, House without a house.
- The brand's logo resets the view, as the brand button does now. The wordmark moves to the top of the account menu. A brand with a wordmark and no logo shows its app name's first letter in the dock.
- **Layers** and the account menu open upward, and scroll inside when they are taller than the room.
- The live chip sits after Layers when a live layer is on: a dot, with its line in the menu it opens.
- The account menu keeps everything it has: theme, Freeform layout, Reset positions, Review tokens, Dictionary, links, Sign out.
- **Where the dock narrows.** It measures the free map, not the window. When its words do not fit, Layers and Search become icons with the same accessible names.
- **On a phone** it has four items: **Work · Map · Search · More**. More opens Flow, House, Layers and the account's entries.
- **The dock never covers an action.** Lists under it end with room to scroll clear of it. On a phone it hides while a sheet is expanded, so two bars never stack at the bottom.
- The dock comes last on the page and in the tab order. A **Skip to views** link at the start of the page goes to it.

### D3. A view's own controls sit in the view

- **Work, Inbox:** the queue's head holds the title, **Graph · Inbox**, one line for the runner (online or not, and how many runs are working), **Run**, and a filter over the rows by title, number or person. Run opens today's Start an agent dialog for the picked item; when that item takes no agent it is off and says why.
- **Work, Graph:** the same switch floats at the top left, with **Waiting on you** and **List** beside it.
- **Runner offline** is said once, in the runner's line. It is not repeated over the page.
- **Narrower than 1200 px**, the queue and the detail take turns beside **Around it**, with **‹ Work** to come back. This replaces the rule that hides Around it there (spec 0016, Where it stands).
- **On a phone** the queue takes the width, and a picked row opens over it (spec 0016 D8, unchanged). The filter is four buttons: All, Waiting, Your move, Open.
- The groups, their order, the count and the actions are spec 0016's, unchanged.

### D4. The palette: one place to go anywhere

- `⌘K` (`Ctrl+K` elsewhere), `/` and the dock's Search open it: a modal dialog with one field and one list.
- It lists nodes, specs and pull requests, issues, runs, words and views, grouped, each row saying where it leads. Nodes keep spec 0008 D3's matching and D4's order.
- `>` lists actions. Only actions that write nothing are offered: switch view, Fit, turn a layer on, change theme, open the Dictionary. Approve, Send back, Land it, Run and Stop are not in it, so a decision is always made beside its facts.
- **Stepping through matches stays.** **Show all on the map** closes the palette and leaves a small strip at the top left with the query, "3 of 33", Previous, Next and Clear. `N` and `P` step, as today.
- `Escape` closes it and gives the focus back to where it was.
- `<corn-search>` is unchanged for a host app. The palette belongs to cornfield's own page.

### D5. The review's strip: Before, Diff, After and the counts together

- A strip along the top, there only while a proposal is open: the spec's number, its title and its pull request with its checks · **Before | Diff | After** and `+4 ~3 −1` · Edit, Play, close.
- Each count goes to its part of Changes. Its accessible name says it in words ("4 added: 3 nodes, 1 link").
- The counts are coloured text, which cornfield does not draw in these colours today. `--corn-changed` and `--corn-removed` are made for marks (3:1). As small text they fall under 4.5:1 in places, to 3.6:1 in the retro theme by day. So two tokens join `--corn-added-text`, made the same way (the mark at 60% with `--corn-text`): **`--corn-changed-text`** and **`--corn-removed-text`**. `core/contrast.js` checks both.
- The counts keep full strength in Before and After. The sign says the kind, so colour is never the only cue.

### D6. One panel on the right, with three tabs

- While a proposal is open, the right side has one panel with tabs: **Review** (Scenarios, then Changes, then the decision's foot), **Words** (the Dictionary) and **Node** (the node panel).
- Picking a node on the map opens Node. Picking a change moves the map and stays on Review.
- **The decision stays in reach.** Its foot is on Review only. The other tabs carry one row, **Back to the decision**, so nobody approves from beside something else.
- The decision is spec 0007's, unchanged: the line saying what Approve does, "Approve anyway?" where it asks, the 5-second undo, and the required note on Send back.
- The pieces keep their boundaries: `corn-changes`, `corn-decision` and `corn-node-panel` are mounted into the panel. `<corn-review>` takes the same layout in the same step, since it shares their stylesheets.
- **On a phone** the review is one sheet, with Before / Diff / After and the counts above its tabs: Changes, Scenarios, Words. The map keeps its 35% (spec 0010 D7). Writing a Send back note takes the full height and hides Approve.

### D7. The theme contract

- New hooks: `view-dock`, `zoom-capsule`, `palette`, `inspector`, `review-strip`. `dock` stays the phone's bottom-sheet dock; it is public, so it is not reused.
- `header` is gone from cornfield's page, and `docs/theming.md` says so under "Changed for a theme". The hooks inside it keep their names where the control still exists (`view-switch`, `preset-*`, `layers-button`, `account-button`, `fit-button`).
- No new colour except the two text tokens in D5. Every control in the dock, the capsule and the strip is `--corn-control-height` high.
- Labels are `strings`, as today.

## Done when

- At 1440, 1280, 1024, 768 and 390 px, in the default and the retro theme, light and dark, no dock, capsule, panel or decision foot covers another. A browser proof on the review rig checks it.
- Every control is at least 44 px on a phone (`test/explorer/target-size.test.js`).
- `cornfield validate` finds every pair at its minimum, the two new tokens among them.
- Everything reachable from today's header is reachable by keyboard, and `docs/accessibility.md` lists the new keys.
- Every address (`?view=`, `?proposal=`, `?pr=`, `?words=` and the rest) opens what it opens today.

## What gets built, in order

Each step is its own pull request and release; cornfield's page keeps working after each.

1. **The capsule** (D1): `explorer/pieces/zoom.js`. Fit leaves the view switch.
2. **The dock** (D2, D3): `explorer/pieces/view-dock.js`, the views' own controls, the queue's head, the phone's four items. `header-fit.js` goes.
3. **The palette** (D4): `explorer/palette-model.js` and `explorer/pieces/palette.js`. Until then the dock's Search opens today's field and list.
4. **The review** (D5, D6): the two text tokens, the strip and `explorer/pieces/inspector.js`.

## Question for the maintainer

- **What should cornfield open on?** Issue #308 asks for Work when a forge is set up. This spec leaves it on the Map, as today, because a change of start page affects every link people already share. Say so in the review if you want Work, and step 2 will do it.

## What is not in this spec

- The always-live Work graph, and the live spend across runs that #308 puts in the runner's line. A run's own cost stays in its detail.
- Actions that write, from the palette (D4).
- A dock, a capsule or a palette as tags for a host app. A host has its own shell.
- Changes to the Words layer, the groups of the Inbox, or what Approve checks.
