// @ts-expect-error -- Vitest runs in Node; the browser package omits Node ambient types.
import {readFileSync} from 'node:fs';
import {describe, expect, it} from 'vitest';

const css = readFileSync('src/lib/slashMenu.css', 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
const rule = (selector: string): string => css.split(`html.ob-app .ob-insert-menu ${selector} {`)[1]?.split('}')[0] ?? '';

describe('slash menu', () => {
  it('is styled in the app only, so exports keep their look', () => {
    const selectors = [...css.matchAll(/([^{};]+)\{/g)].map((match) => match[1].trim()).filter((name) => !/^(@|from$)/.test(name));
    expect(selectors.length).toBeGreaterThan(5);
    for (const selector of selectors) expect(selector).toMatch(/^html\.ob-app \.ob-insert-menu\b/);
  });

  it('marks the selected row with the menu fill, not with weight', () => {
    expect(rule('[role=\'option\'][aria-selected=\'true\']')).toContain('var(--menu-fill)');
    expect(rule('[role=\'option\'] > span')).toContain('font-weight: 400');
    expect(css.match(/font-weight/g)).toHaveLength(2); // the label and the group heading
  });

  it('only moves when motion is welcome', () => {
    const [still, moving] = css.split('@media (prefers-reduced-motion: no-preference) {');
    expect(moving.split('}')[0]).toContain('animation: ob-insert-menu-enter');
    expect(still + moving.slice(moving.indexOf('}'))).not.toMatch(/\b(animation|transition)\b/);
  });
});
