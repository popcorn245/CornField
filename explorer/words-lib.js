/**
 * @module explorer/words-lib
 *
 * What words.js loads only once a project has a glossary (spec 0013): reading the glossary (core/words.js) and what the Words layer, the search and the
 * node panel make of it (words-model.js, words-panel-model.js). A map whose project has no glossary loads none of it: words.js imports this with
 * `import()`, the first time a config carries words.
 */

export { clientGlossary, wordsParam } from '../core/words.js';
export { chipsOf, findWords, pickLine, pickOf, wordIndex, wordsRowOf } from './words-model.js';
export { threadDraft, wordsSectionHtml } from './words-panel-model.js';
