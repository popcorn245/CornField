// @vitest-environment happy-dom
/**
 * The project's words cost a map nothing until a glossary comes (spec 0013): words.js imports the glossary's reading and its models (words-lib.js)
 * only when a config carries words, then takes them as if the config had come a moment later. A newer config by then wins.
 */
import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
// @ts-expect-error plain JS modules, no declarations
import { createInstance } from '../../explorer/instance.js';
// @ts-expect-error plain JS modules, no declarations
import { loadWordsLib, setWords, wordsOf } from '../../explorer/words.js';

const EXPLORER = path.resolve(__dirname, '../../explorer');
const WORDS = [{ id: 'invoice', name: 'Invoice', meaning: 'A request for payment.' }];

describe('the words load when a glossary comes', () => {
  it('words.js, which every map loads, imports none of the glossary\'s reading or its models', () => {
    const src = fs.readFileSync(path.join(EXPLORER, 'words.js'), 'utf8');
    const statics = [...src.matchAll(/^import [^;]+ from '([^']+)';/gm)].map((m) => m[1]);
    expect(statics.filter((p) => /words|glossary/.test(p))).toEqual([]);
    expect(src).toContain("import('./words-lib.js')");
  });

  it('takes a glossary once words-lib.js is in, and the newest config wins', async () => {
    const inst = createInstance({ root: document });
    setWords(inst, WORDS);
    setWords(inst, [{ id: 'payment', name: 'Payment', meaning: 'Money paid.' }]);
    await loadWordsLib();
    await new Promise((r) => setTimeout(r, 0));
    expect(wordsOf(inst).glossary.list.map((w) => w.id)).toEqual(['payment']);
    setWords(inst, null);
    expect(wordsOf(inst).glossary).toBe(null);
  });
});
