/**
 * @module core/ai-words
 *
 * The AI coding shelf (spec 0013 D6): words that explain cornfield and AI coding to a newcomer, each with its meaning and where you meet it in cornfield.
 * Written for cornfield in our own words and shipped with it. These words explain; they never tag nodes (that is the project's glossary, core/words.js).
 * It imports nothing, so the browser loads this same file.
 *
 *   AI_SECTIONS           the shelf's sections, in order
 *   AI_WORDS              the words, in the shelf's order: `{ id, name, meaning, where, section }`
 *   aiWord(id)            one word, or undefined
 *   findAiWords(query)    the words a query finds by name, then by meaning or where you meet it
 */

/** The shelf's sections, in order */
export const AI_SECTIONS = Object.freeze(['The model', 'In cornfield', 'Ways of working']);

const word = (id, name, section, meaning, where) => Object.freeze({ id, name, section, meaning, where });

/** The words, in the shelf's order */
export const AI_WORDS = Object.freeze([
  word('agent', 'Agent', 'The model',
    'A model that takes steps on its own: it reads files, runs commands and writes code, looks at what happened, and goes on.',
    'The Runs tab of the Work list, where agent-made work is marked Agent.'),
  word('context-window', 'Context window', 'The model',
    'Everything the model can see at once: your words, the files it read and its own answers. When it fills, the oldest parts drop out.',
    'Why a run starts from a short brief, and why a handoff is written down.'),
  word('run', 'Run', 'In cornfield',
    'One piece of work an agent does, from being asked to done or stopped.',
    'The Runs tab of the Work list, and Runs in flight on the map.'),
  word('runner', 'Runner', 'In cornfield',
    'The program on your machine or in CI that starts agents. Cornfield asks for a run; the runner does it.',
    'Ask the runner, in the Work view, and the Runner kind of review token.'),
  word('thread', 'Thread', 'In cornfield',
    'A conversation on the forge that points at the map with [[mentions]].',
    'The Threads tab of the Work list, and Start a thread about this in a node\'s panel.'),
  word('proposal', 'Proposal', 'In cornfield',
    'A planned change to the map, looked at and approved before it is built.',
    'Proposals, in the menu at the top right: the Before, Diff and After of a change.'),
  word('spec', 'Spec', 'In cornfield',
    'The written plan behind a proposal: what it decides and what gets built, in order.',
    'A proposal\'s spec pull request, and Copy Spec in a node\'s panel.'),
  word('work', 'Work', 'In cornfield',
    'Threads, issues, pull requests, proposals, runs and deploys, drawn as nodes with what they touch.',
    'The Work view, beside Map and Flow.'),
  word('handoff', 'Handoff', 'Ways of working',
    'Passing work on to a fresh session with a short written summary, so the new one does not start cold.',
    'A run\'s brief, and the last comment of a thread before an agent takes it up.'),
  word('grilling', 'Grilling', 'Ways of working',
    'The agent asks one question at a time until the plan is sharp, and writes down the words it settles on.',
    'Start a thread about this word: the thread is where the grilling happens, and the glossary is what it writes.'),
]);

const BY_ID = new Map(AI_WORDS.map((w) => [w.id, w]));

/** One word of the shelf, or undefined */
export const aiWord = (id) => BY_ID.get(id);

/** The words a query finds: by name first, then by meaning or where you meet it, each in the shelf's order. No query: all of them */
export function findAiWords(query) {
  const q = String(query || '').trim().toLowerCase();
  if (!q) return AI_WORDS.slice();
  const name = [];
  const rest = [];
  for (const w of AI_WORDS) {
    if (w.name.toLowerCase().includes(q) || w.id.includes(q)) name.push(w);
    else if (w.meaning.toLowerCase().includes(q) || w.where.toLowerCase().includes(q)) rest.push(w);
  }
  return [...name, ...rest];
}
