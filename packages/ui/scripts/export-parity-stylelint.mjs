import {readFileSync} from 'node:fs';
import postcss from 'postcss';
import stylelint from 'stylelint';

const ruleName = 'design-tokens/export-parity';
// Only the independent light mirror establishes availability. The five
// tween tokens are emitted directly by toHtml.ts (foundationTokens.test.ts).
const mirrored = new Set(['--motion-fast', '--motion-base', '--motion-slow', '--ease-out-soft', '--ease-in-out-soft']);
const tokens = postcss.parse(readFileSync(new URL('../src/export/exportTokens.css', import.meta.url), 'utf8'));
tokens.walkDecls(/^--/, decl => mirrored.add(decl.prop));

// Tailwind resolves theme(), --theme() and --spacing() at build time, including in
// @media parameters. Keep the dependency visible through plain aliases.
const themeLookup = /(?:\btheme|--spacing)\s*\(/;
const variables = value => [...value.matchAll(/var\(\s*(--[\w-]+)/g)].map(match => match[1]);
const tailwindNamespace = /^--(?:tw-|color-|font-|text-|tracking-|leading-|breakpoint-|container-|spacing(?:-|$)|radius-|shadow-|inset-shadow-|drop-shadow-|blur-|perspective-|aspect-|ease-|animate-|default-)/;
function inside(node, predicate) {
  for (let parent = node.parent; parent; parent = parent.parent) {
    if (predicate(parent)) return true;
  }
  return false;
}
const inTheme = node => inside(node, parent => parent.type === 'atrule' && parent.name === 'theme');
const inCore = node => inside(node, parent =>
  (parent.type === 'rule' && /\.obe-[\w-]+/.test(parent.selector))
  || (parent.type === 'atrule' && parent.name === 'utility' && parent.params.startsWith('obe-')));

export default stylelint.createPlugin(ruleName, enabled => (root, result) => {
  if (!enabled) return;
  // Static mirror files are declaration-only contracts, so guard their entire
  // dependency graph, including root declarations without an .obe-* consumer.
  const mirror = /[/\\]exportTokens(?:Dark)?\.css$/.test(root.source?.input.file ?? '');
  const theme = new Set();
  const lookups = new Set();
  const plain = new Map();
  root.walkDecls(/^--/, decl => {
    if (inTheme(decl)) theme.add(decl.prop);
    else if (themeLookup.test(decl.value)) lookups.add(decl.prop);
    else plain.set(decl.prop, [...(plain.get(decl.prop) ?? []), ...variables(decl.value)]);
  });
  // FF-6 mirrors plain root/dark declarations only. This deliberately does not
  // authorize Tailwind-generated dependencies, even through a plain alias.
  function generated(name, seen = new Set()) {
    if (seen.has(name)) return false;
    seen.add(name);
    if (lookups.has(name) || name.startsWith('--tw-')) return true;
    if ((theme.has(name) || tailwindNamespace.test(name)) && !mirrored.has(name)) return true;
    if (plain.has(name)) return plain.get(name).some(ref => generated(ref, seen));
    return theme.has(name) || tailwindNamespace.test(name);
  }
  const dependsOnTheme = value => themeLookup.test(value) || variables(value).some(name => generated(name));
  function report(node) {
    stylelint.utils.report({ruleName, result, node, severity: 'error',
      message: `Core block CSS must use plain export-mirrored tokens; Tailwind dependencies await FF-6: ${node.toString()}`});
  }
  root.walkDecls(decl => {
    if ((mirror || inCore(decl)) && dependsOnTheme(decl.value)) report(decl);
  });
  root.walkAtRules(node => {
    if ((mirror || inCore(node)) && (node.name === 'apply' || dependsOnTheme(node.params))) report(node);
  });
});
