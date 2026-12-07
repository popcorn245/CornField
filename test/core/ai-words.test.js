/**
 * @vitest-environment node
 *
 * The AI coding shelf (spec 0013 D6, core/ai-words.js): the ten words the spec names, each with a meaning and where you meet it in cornfield, in the
 * shelf's sections; and finding one.
 */
import { describe, it, expect } from 'vitest';
import { AI_SECTIONS, AI_WORDS, aiWord, findAiWords } from '../../core/ai-words.js';
import { wordId } from '../../core/words.js';

describe('the AI coding shelf', () => {
  it('holds the words the spec names, in its sections', () => {
    expect(AI_WORDS.map((w) => w.name)).toEqual(['Agent', 'Context window', 'Run', 'Runner', 'Thread', 'Proposal', 'Spec', 'Work', 'Handoff', 'Grilling']);
    for (const w of AI_WORDS) {
      expect(w.id).toBe(wordId(w.name));
      expect(AI_SECTIONS).toContain(w.section);
      expect(w.meaning.length).toBeGreaterThan(20);
      expect(w.where.length).toBeGreaterThan(10);
    }
    expect(new Set(AI_WORDS.map((w) => w.id)).size).toBe(AI_WORDS.length);
  });
  it('cannot be changed by the page', () => {
    expect(Object.isFrozen(AI_WORDS)).toBe(true);
    expect(Object.isFrozen(aiWord('run'))).toBe(true);
  });
  it('finds a word by its name first, then by its meaning or where you meet it', () => {
    expect(findAiWords('run').map((w) => w.id).slice(0, 2)).toEqual(['run', 'runner']);
    expect(findAiWords('forge').map((w) => w.id)).toEqual(['thread']);
    expect(findAiWords('')).toHaveLength(AI_WORDS.length);
    expect(findAiWords('zebra')).toEqual([]);
    expect(aiWord('nope')).toBe(undefined);
  });
});
