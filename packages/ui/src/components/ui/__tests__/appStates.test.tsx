import {render} from '@testing-library/react';
import {describe, expect, it, vi} from 'vitest';
// @ts-expect-error -- Vitest runs in Node; the browser package omits Node ambient types.
import {readFileSync} from 'node:fs';
import {sectionLabel} from '@/components/database/databaseRecipes';
import {ThemeProvider} from '@/providers/ThemeProvider';

// Vitest blanks CSS imports, so stand in a recognisable rule.
const sheet = vi.hoisted(() => '.app-states-probe { outline: none; }');
vi.mock('@/lib/appStates.css?raw', () => ({default: sheet}));
const css = (name: string): string => readFileSync(`src/lib/${name}.css`, 'utf8');

describe('app-only states', () => {
  it('are in the head while the app is mounted, and gone after', () => {
    const sheets = () => [...document.head.querySelectorAll('style')].filter((style) => style.textContent === sheet);
    const {unmount} = render(<ThemeProvider>page</ThemeProvider>);
    expect(sheets()).toHaveLength(1);
    unmount();
    expect(sheets()).toHaveLength(0);
  });

  it('stop transitions under Reduce Motion but leave animations their end event', () => {
    expect(css('appStates')).toContain('transition-duration: 0s !important');
    expect(css('appStates')).not.toContain('animation-duration');
  });

  it('never hang the off switch edge on the outline a focus ring needs', () => {
    const block = css('ableControls').split("[aria-checked='false'] {")[1].split('/* With increased')[0];
    expect(block).toContain('&::after');
    expect(block).not.toContain('outline');
  });

  it('write database menu labels in sentence case', () => {
    expect(sectionLabel).not.toMatch(/uppercase|tracking/);
  });
});
