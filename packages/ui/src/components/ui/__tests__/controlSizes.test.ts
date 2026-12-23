// @ts-expect-error -- Vitest runs in Node; the browser package omits Node ambient types.
import {readFileSync, readdirSync} from 'node:fs';
import ts from 'typescript';
import {describe, expect, it} from 'vitest';

const css = readFileSync('src/lib/touchControls.css', 'utf8');
const sources = (dir: string): string[] => readdirSync(dir, {withFileTypes: true}).flatMap((entry: {name: string; isDirectory: () => boolean}) => {
  const path = `${dir}/${entry.name}`;
  if (entry.isDirectory()) return entry.name === '__tests__' ? [] : sources(path);
  return entry.name.endsWith('.tsx') ? [path] : [];
});

/** In the viewer bundle, which must not change yet. It renders at 36px. */
const EXPORTED = 'src/components/ArtifactOverlay.tsx';
const CONTROLS = new Set(['Button', 'IconButton']);
const HEIGHT = /(?:^|\s)(?:[^\s:]+:)*!?(?:h|size)-(?!auto\b)\S+/;

/** Heights a caller writes onto a shared control. The size prop owns the height:
 *  a class such as `h-7` does not replace `h-control-lg`, so it is silently lost. */
function overrides(name: string, code: string): string[] {
  const file = ts.createSourceFile(name, code, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  const found: string[] = [];
  const texts = (node: ts.Node): string[] => [
    ...(ts.isStringLiteralLike(node) || ts.isTemplateHead(node) || ts.isTemplateMiddleOrTemplateTail(node) ? [node.text] : []),
    ...node.getChildren(file).flatMap(texts),
  ];
  const visit = (node: ts.Node) => {
    if ((ts.isJsxOpeningElement(node) || ts.isJsxSelfClosingElement(node)) && CONTROLS.has(node.tagName.getText(file))) {
      for (const attr of node.attributes.properties) {
        if (!ts.isJsxAttribute(attr) || attr.name.getText(file) !== 'className' || !attr.initializer) continue;
        for (const text of texts(attr.initializer)) {
          const height = HEIGHT.exec(text)?.[0].trim();
          if (height) found.push(`${name}:${file.getLineAndCharacterOfPosition(node.getStart(file)).line + 1} ${height}`);
        }
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(file);
  return found;
}

describe('shared control heights', () => {
  it('finds a height hidden in a string, a cn() call and a template', () => {
    expect(overrides('a.tsx', '<Button className="flex h-7" />')).toEqual(['a.tsx:1 h-7']);
    expect(overrides('a.tsx', "<Button className={cn('px-2', on && 'md:h-8')} />")).toEqual(['a.tsx:1 md:h-8']);
    expect(overrides('a.tsx', '<IconButton className={`size-7 ${x}`} />')).toEqual(['a.tsx:1 size-7']);
    expect(overrides('a.tsx', '<Button size="sm" className="w-7 p-0"><X className="h-4" /></Button>')).toEqual([]);
  });

  it('are set by the size prop, never by a class at the call site', () => {
    const files = sources('src').filter((path) => path !== EXPORTED);
    expect(files.length).toBeGreaterThan(100);
    expect(files.flatMap((path) => overrides(path, readFileSync(path, 'utf8')))).toEqual([]);
  });
});

describe('touch sizes', () => {
  it('follow the pointer, not the window width, and only in the app', () => {
    expect(css).toContain('@media (pointer: coarse)');
    expect(css).not.toMatch(/width\s*[:<>]\s*\d+(?:px|rem)\s*\)/);
    const selectors = [...css.matchAll(/^ {2}([^\s/*}][^{]*)\{/gm)].map((match) => match[1].trim());
    expect(selectors.length).toBeGreaterThan(0);
    for (const selector of selectors) expect(selector).toMatch(/^html\.ob-app\b/);
  });

  it('grow menu rows, even in a menu opened inside the document', () => {
    const height = (selector: string) => css.split(`${selector} {`)[1]?.match(/--height-control-sm: (\d+)px/)?.[1];
    expect(height('html.ob-app :is(.obe-root, .ob-fixed-controls)')).toBe('28');
    expect(height("html.ob-app :is(.obe-insert-menu, [role='menu'], [role='listbox'])")).toBe('36');
    expect(css.indexOf('.obe-insert-menu')).toBeGreaterThan(css.indexOf('.obe-root'));
  });

  it('give the small icon buttons in headers and toolbars a 36px target', () => {
    const read = (path: string): string => readFileSync(`src/components/${path}`, 'utf8');
    expect(read('SplitPane.tsx')).not.toContain('size="sm"');
    expect(read('PageHeaderControls.tsx')).not.toContain('size="sm"');
    expect(read('database/databaseMenus.tsx')).not.toContain("iconButtonVariants({size: 'sm'})");
    expect(read('BreadcrumbCluster.tsx')).toContain("last ? 'ob-hit'");
    expect(read('TitlebarTabs.tsx')).toContain('ob-tab-add');
    expect(css).toMatch(/\.ob-hit::before \{[^}]*width: 36px;\s*height: 36px;/);
    expect(css).toMatch(/\.ob-tab-add \{\s*min-width: 36px;\s*height: 36px;/);
  });
});
