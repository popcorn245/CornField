// Type declarations for the tags. StencilRS writes dist/types/components.d.ts itself during the Vite build (`dts: { standalone: true }` in
// vite.lib.config.ts, since 0.9.0: self-contained, nothing imported from the unpublished sources or from @stencil/core). This adds what a package
// needs around it: index.d.ts (the root export, with `version`) and one <tag>.d.ts per component, for the exports map.
//
//   writeTypes(outDir)      dist/types/index.d.ts and one <tag>.d.ts per component, beside StencilRS's components.d.ts
//   analyzeComponents()     each component's tag, properties, events and methods, from StencilRS's analyze() (the tests hold the public surface to it)
import { mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { analyze } from '@popcorn245/stencilrs';
import { PACKAGE, componentTags } from './shared.mjs';

/** `corn-node-panel` → `CornNodePanel`: StencilRS names every declaration from the tag, as Stencil does */
const pascal = (tag) => tag.split('-').map((p) => p[0].toUpperCase() + p.slice(1)).join('');

/** The analyzed components of src/components/<name>/<name>.tsx, in tag order */
export function analyzeComponents() {
  const dir = join(PACKAGE, 'src', 'components');
  const out = [];
  for (const name of readdirSync(dir)) {
    const file = join(dir, name, `${name}.tsx`);
    const result = analyze(readFileSync(file, 'utf8'), file, { complexTypes: false, resolveImports: true });
    const errors = (result.diagnostics || []).filter((d) => d.level === 'error' || d.severity === 'error');
    if (errors.length) throw new Error(`${name}.tsx: ${errors.map((d) => d.messageText || d.message).join('; ')}`);
    out.push(...result.components);
  }
  return out.sort((a, b) => (a.tagName < b.tagName ? -1 : 1));
}

/** The files around components.d.ts, by name */
export function typesFor(tags = componentTags()) {
  const cls = (tag) => pascal(tag);
  const files = {
    'index.d.ts': [
      // `.js`: a consumer under moduleResolution node16/nodenext needs the extension (TypeScript maps it to components.d.ts); bundler takes it too
      "export * from './components.js';",
      '/** The version of cornfield these components were built from (the server reports the same number) */',
      'export declare const version: string;',
      ...tags.map((tag) => `export declare const ${cls(tag)}: { prototype: HTML${cls(tag)}Element; new (): HTML${cls(tag)}Element };`),
      '',
    ].join('\n'),
  };
  for (const tag of tags) files[`${tag}.d.ts`] = `export * from './components.js';\nexport declare const ${cls(tag)}: { prototype: HTML${cls(tag)}Element; new (): HTML${cls(tag)}Element };\n`;
  return files;
}

export function writeTypes(outDir) {
  const files = typesFor();
  mkdirSync(outDir, { recursive: true });
  for (const [name, text] of Object.entries(files)) writeFileSync(join(outDir, name), text);
  return ['components.d.ts', ...Object.keys(files)];
}
