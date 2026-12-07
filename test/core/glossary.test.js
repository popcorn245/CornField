/**
 * @vitest-environment node
 *
 * The project's words (spec 0013 step 1): the glossary grill-with-docs keeps, read in its format; a GLOSSARY-MAP.md's areas;
 * nodes' words held to the glossary, with suggestions that never fail validate; sync keeping hand-written words; the config key;
 * and the words in the page's data.
 */
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { clientWords, nameTokens, nodeWordProblems, parseGlossary, parseGlossaryMap, readGlossary, wordId } from '../../core/glossary.js';
import { repoReader } from '../../core/repo.js';
import { planSync } from '../../core/sync.js';
import { configProblems, loadConfig } from '../../core/config.js';
import { clientConfig } from '../../server/server.js';

const BILLING = `# Billing

Billing turns delivered orders into money.

## Language

**Invoice**:
A request for payment for an **Order**, sent to its **Customer** after delivery.
_Avoid_: Bill, payment request

**Customer**:
A person or organization that places an **Order**.
_Avoid_: Client, buyer.

### Money

**Order line**: One product and its count on an **Order**.

**Order**:
What a **Customer** asks for, in one go.
`;

describe('wordId', () => {
  it('is the name in lower case, a hyphen for each space', () => {
    expect(wordId('Invoice')).toBe('invoice');
    expect(wordId('Order line')).toBe('order-line');
    expect(wordId('  Order   line ')).toBe('order-line');
    expect(wordId('E-mail')).toBe('e-mail');
    expect(wordId("Customer's")).toBe('customers');
  });
});

describe('parseGlossary', () => {
  it('reads each word: its name, meaning, words to avoid, area and section', () => {
    const { area, words, problems } = parseGlossary(BILLING, 'GLOSSARY.md');
    expect(problems).toEqual([]);
    expect(area).toBe('Billing');
    expect(words.map((w) => w.id)).toEqual(['invoice', 'customer', 'order-line', 'order']);
    const invoice = words[0];
    expect(invoice).toMatchObject({ name: 'Invoice', area: 'Billing', section: null, file: 'GLOSSARY.md', avoid: ['Bill', 'payment request'] });
    expect(invoice.meaning).toBe('A request for payment for an **Order**, sent to its **Customer** after delivery.');
    expect(invoice.named).toEqual(['order', 'customer']);
    expect(words[1].avoid).toEqual(['Client', 'buyer']); // the trailing full stop is dropped
    expect(words[2]).toMatchObject({ name: 'Order line', section: 'Money', meaning: 'One product and its count on an **Order**.' });
  });

  it('takes the colon inside the bold too, and leaves bold prose and code alone', () => {
    const text = '# A\n\n**Note** this intro line is not a word.\n\n**Run:**\nOne go of an agent.\n\n```\n**Fake**:\nnot a word\n```\n';
    const { words } = parseGlossary(text);
    expect(words.map((w) => w.name)).toEqual(['Run']);
  });

  it('reads a labelled line as a field of the word, not part of its meaning', () => {
    const text = '# Plan\n\n**Goal**:\nA definite outcome with no date; it is reached through **Quests**.\n_Name it_: a finishing verb and the thing: Release an EP, Buy a House.\n_Avoid_: Dream, objective\n';
    const [goal] = parseGlossary(text).words;
    expect(goal.meaning).toBe('A definite outcome with no date; it is reached through **Quests**.');
    expect(goal.meaning).not.toContain('Name it');
    expect(goal.fields).toEqual([{ label: 'Name it', text: 'a finishing verb and the thing: Release an EP, Buy a House.' }]);
    expect(goal.avoid).toEqual(['Dream', 'objective']);
  });

  it('keeps two fields in file order', () => {
    const text = '# Plan\n\n**Quest**:\n_Name it_: a verb and its object.\nA step toward a goal.\n_Test_: done in a season.\n';
    const [quest] = parseGlossary(text).words;
    expect(quest.meaning).toBe('A step toward a goal.');
    expect(quest.fields).toEqual([{ label: 'Name it', text: 'a verb and its object.' }, { label: 'Test', text: 'done in a season.' }]);
  });

  it('counts a word a field names in bold as a related word', () => {
    const text = '# Plan\n\n**Quest**:\nA step.\n_Name it_: smaller than its **Goal**.\n\n**Goal**:\nAn outcome.\n';
    const { words } = parseGlossary(text);
    expect(words[0].named).toEqual(['goal']);
    const g = readGlossary({ exists: (rel) => rel === 'GLOSSARY.md', read: () => text });
    expect(g.words[0].related).toEqual(['goal']);
  });

  it('reads a labelled line before any meaning as a field, and the word still needs a meaning', () => {
    const { words, problems } = parseGlossary('# A\n\n**Lone**:\n_Name it_: a noun.\n\n**Full**:\n_Name it_: a verb.\nIt is.\n', 'G.md');
    expect(problems).toEqual(['G.md: the word "Lone" has no meaning.']);
    expect(words[0].fields).toEqual([{ label: 'Name it', text: 'a noun.' }]);
    expect(words[1]).toMatchObject({ meaning: 'It is.', fields: [{ label: 'Name it', text: 'a verb.' }] });
  });

  it('reads a glossary without labelled lines as before: no fields', () => {
    for (const w of parseGlossary(BILLING).words) expect(w.fields).toEqual([]);
  });

  it('says when a word has no meaning', () => {
    expect(parseGlossary('# A\n\n**Empty**:\n\n**Full**:\nIt is.\n', 'G.md').problems).toEqual(['G.md: the word "Empty" has no meaning.']);
  });
});

describe('parseGlossaryMap', () => {
  it('lists the areas under Contexts, and not the relationships', () => {
    const map = '# Glossary Map\n\n## Contexts\n\n- [Ordering](./src/ordering/GLOSSARY.md): receives orders\n- [Billing](./src/billing/GLOSSARY.md): makes invoices\n\n## Relationships\n\n- [Not](./x.md): a link here is not an area\n- **Ordering → Billing**: events\n';
    expect(parseGlossaryMap(map)).toEqual([
      { name: 'Ordering', href: './src/ordering/GLOSSARY.md', about: 'receives orders' },
      { name: 'Billing', href: './src/billing/GLOSSARY.md', about: 'makes invoices' },
    ]);
  });
});

let base;
let repo;
const write = (rel, text) => { fs.mkdirSync(path.dirname(path.join(repo, rel)), { recursive: true }); fs.writeFileSync(path.join(repo, rel), text); };
beforeEach(() => {
  base = fs.mkdtempSync(path.join(os.tmpdir(), 'cornfield-words-'));
  repo = path.join(base, 'repo');
  fs.mkdirSync(repo);
});
afterEach(() => fs.rmSync(base, { recursive: true, force: true }));

describe('readGlossary', () => {
  it('is null when the repo has no glossary', () => {
    expect(readGlossary(repoReader(repo))).toBeNull();
  });

  it('reads GLOSSARY.md at the root, and ties the words a meaning names', () => {
    write('GLOSSARY.md', BILLING);
    const g = readGlossary(repoReader(repo));
    expect(g.files).toEqual(['GLOSSARY.md']);
    expect(g.problems).toEqual([]);
    expect(g.words.find((w) => w.id === 'invoice').related).toEqual(['order', 'customer']);
    expect(g.words[0]).not.toHaveProperty('named');
  });

  it('reads each area a GLOSSARY-MAP.md lists, and refuses one outside the repo', () => {
    write('GLOSSARY-MAP.md', '# Glossary Map\n\n## Contexts\n\n- [Billing](./billing/GLOSSARY.md): money\n- [Ops](./ops/GLOSSARY.md): running it\n- [Away](../elsewhere/GLOSSARY.md): not ours\n- [Web](https://example.org/GLOSSARY.md): not a path\n- [Gone](./gone/GLOSSARY.md): missing\n');
    write('billing/GLOSSARY.md', BILLING);
    write('ops/GLOSSARY.md', '# Ops\n\n**Deploy**:\nPutting a build live.\n\n**Invoice**:\nTwice.\n');
    fs.mkdirSync(path.join(base, 'elsewhere'));
    fs.writeFileSync(path.join(base, 'elsewhere', 'GLOSSARY.md'), '# Secret\n\n**Secret**:\nNever read.\n');
    const g = readGlossary(repoReader(repo));
    expect(g.files).toEqual(['billing/GLOSSARY.md', 'ops/GLOSSARY.md']);
    expect(g.words.map((w) => w.id)).toEqual(['invoice', 'customer', 'order-line', 'order', 'deploy']);
    expect(g.words.find((w) => w.id === 'deploy')).toMatchObject({ area: 'Ops', file: 'ops/GLOSSARY.md' });
    expect(g.problems.join('\n')).toMatch(/"\.\.\/elsewhere\/GLOSSARY\.md" for "Away", which is outside the repo/);
    expect(g.problems.join('\n')).toMatch(/"https:\/\/example\.org\/GLOSSARY\.md" for "Web": a glossary is a path inside the repo/);
    expect(g.problems.join('\n')).toMatch(/"\.\/gone\/GLOSSARY\.md" for "Gone", which is not in the repo/);
    expect(g.problems.join('\n')).toMatch(/the word "Invoice" is also in billing\/GLOSSARY\.md/);
    expect(JSON.stringify(g)).not.toContain('Never read');
  });

  it('takes a plural in bold for its word', () => {
    write('GLOSSARY.md', '# A\n\n**Goal**:\nMade of **Quests** and **Pull requests**, and **Goals** of its own.\n\n**Quest**:\nA line of work.\n\n**Pull request**:\nA change.\n');
    expect(readGlossary(repoReader(repo)).words[0].related).toEqual(['quest', 'pull-request']);
  });

  it('reads the glossary where the config says', () => {
    write('docs/GLOSSARY.md', BILLING);
    expect(readGlossary(repoReader(repo), 'docs/GLOSSARY.md').files).toEqual(['docs/GLOSSARY.md']);
  });
});

describe('nodeWordProblems', () => {
  const glossary = () => { write('GLOSSARY.md', BILLING); return readGlossary(repoReader(repo)); };

  it('holds node words to the glossary: an unknown word is an error', () => {
    const topology = { nodes: [{ id: 'a', label: 'a', words: ['invoice'] }, { id: 'b', label: 'b', words: ['nope'] }, { id: 'c', label: 'c', words: 'invoice' }] };
    const { errors } = nodeWordProblems(topology, glossary());
    expect(errors).toEqual(['Node "b" has the word "nope", which is not in the glossary.', "Node \"c\" has 'words' that is not a list of word ids."]);
  });

  it('says a node with words needs a glossary', () => {
    expect(nodeWordProblems({ nodes: [{ id: 'a', words: ['invoice'] }] }, null).errors[0]).toMatch(/the repo has no glossary/);
    expect(nodeWordProblems({ nodes: [{ id: 'a', words: [] }] }, null).errors).toEqual([]);
  });

  it('suggests a word a name holds, and flags a word to avoid, and never fails for either', () => {
    const topology = { nodes: [
      { id: 'invoices', label: 'invoices' },
      { id: 'api-invoice', label: '/api/v1/invoices/:id', words: ['invoice'] },
      { id: 'order-lines', label: 'OrderLines' },
      { id: 'bills', label: 'bills' },
      { id: 'clients-page', label: '/clients' },
    ] };
    const { errors, notes, avoided } = nodeWordProblems(topology, glossary());
    expect(errors).toEqual([]);
    expect(notes).toContain('  suggestion: "invoices" could carry the word "invoice" (its name holds "Invoice").');
    expect(notes.some((n) => n.includes('"api-invoice" could carry the word "invoice"'))).toBe(false);
    expect(notes).toContain('  suggestion: "order-lines" could carry the word "order-line" (its name holds "Order line").');
    expect(notes).toContain('  suggestion: "bills" uses "Bill", a word to avoid; the glossary says "Invoice".');
    expect(avoided).toEqual([{ node: 'bills', word: 'invoice', used: 'Bill' }, { node: 'clients-page', word: 'customer', used: 'Client' }]);
  });

  it('splits a name at case changes and punctuation', () => {
    expect(nameTokens('InvoiceLine_v2/api')).toEqual(['invoice', 'line', 'v2', 'api']);
  });
});

describe('sync and words', () => {
  it('keeps hand-written words and adds a deriver\'s', () => {
    const topology = { nodes: [{ id: 'm', type: 'core', label: 'm', file: 'm.js', words: ['invoice'] }], edges: [] };
    const kept = planSync(topology, { nodes: [{ id: 'm', type: 'core', label: 'm', file: 'm.js' }], edges: [] });
    expect(kept.changes).toEqual([]);
    expect(kept.next.nodes[0].words).toEqual(['invoice']);
    const added = planSync(topology, { nodes: [{ id: 'm', type: 'core', label: 'm', file: 'm.js', words: ['invoice', 'order'] }], edges: [] });
    expect(added.changes).toEqual(['m: words + order']);
    expect(added.next.nodes[0].words).toEqual(['invoice', 'order']);
  });
});

describe('the words config', () => {
  it('takes { glossary } as a Markdown path in the repo', () => {
    expect(configProblems({ words: { glossary: 'docs/GLOSSARY.md' } })).toEqual([]);
    expect(configProblems({ words: 'GLOSSARY.md' })[0]).toMatch(/"words" is \{ glossary \}/);
    expect(configProblems({ words: { glossary: '../GLOSSARY.md' } })[0]).toMatch(/inside the repo/);
    expect(configProblems({ words: { glossary: 'GLOSSARY.txt' } })[0]).toMatch(/Markdown file/);
    expect(configProblems({ words: { glossary: 'GLOSSARY.md', shelf: 1 } })).toEqual(['words.shelf: the only key is glossary.']);
  });

  it('defaults to GLOSSARY.md', async () => {
    const config = await loadConfig(repo);
    expect(config.words).toEqual({ glossary: 'GLOSSARY.md' });
  });
});

describe('the page\'s data', () => {
  it('carries the glossary\'s words, or null without a glossary', async () => {
    const config = await loadConfig(repo);
    expect(clientConfig(config).words).toBeNull();
    write('GLOSSARY.md', BILLING);
    const words = clientConfig(config).words;
    expect(words.map((w) => w.id)).toEqual(['invoice', 'customer', 'order-line', 'order']);
    expect(words[0]).toEqual({ id: 'invoice', name: 'Invoice', meaning: 'A request for payment for an **Order**, sent to its **Customer** after delivery.', avoid: ['Bill', 'payment request'], fields: [], area: 'Billing', section: null, related: ['order', 'customer'], file: 'GLOSSARY.md' });
    expect(clientWords(null)).toBeNull();
  });
});
