import {expect, it} from 'vitest';
import {guardArtifactScript} from '../guardArtifactScript';

it('rejects incomplete scripts, markup boundaries and module syntax before embedding', () => {
  for (const text of [
    '})(); document.title = "unexpected"; (()=>{', '/*', '<!-- comment', '--> comment',
    'const x = "</ScRiPt>";', 'export const x = 1;', 'import "external";', 'import("external")',
    'return;', '#!/bin/js', 'eval("1")', 'new Function("1")', 'fetch("/")',
  ]) expect(guardArtifactScript(text), text).toBeNull();
  expect(guardArtifactScript('"use strict";\r\n/* hi */\r\n// last')).toContain('"use strict";\n/* hi */\n// last\n');
});

it('allows only the exact wrapped text and rejects an entire incompatible document', async () => {
  const {assetsIslandScript} = await import('@book.dev/sdk');
  const {inlineScriptHash} = await import('../exportCsp');
  const {artifactPolicy} = await import('../artifactPolicy');
  const plan = (data: string) => artifactPolicy(assetsIslandScript({
    counter: {mime: 'text/html', encoding: 'utf8', data},
  }))!;
  const source = 'document.title = "📓";\r\n// end';
  const valid = '<script>' + source + '</script>';
  const result = plan(valid);
  expect(result.scripts).toEqual([inlineScriptHash(guardArtifactScript(source)!)]);
  expect(result.scripts).not.toContain(inlineScriptHash(source));
  for (const extra of ['<script type="module">1</script>', '<script src="remote.js"></script>',
    '<button onclick="go()">', '<script>2</script>', '<img src="https://example.test/a">']) {
    expect(plan(valid + extra).scripts).toEqual([]);
  }
  expect(plan('<script type="module">1</script>').scripts).toEqual([]);
});
