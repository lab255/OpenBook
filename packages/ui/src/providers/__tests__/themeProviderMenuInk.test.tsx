import {render} from '@testing-library/react';
import {renderToString} from 'react-dom/server';
import {describe, expect, it, vi} from 'vitest';
import {ThemeProvider} from '../ThemeProvider';

// Vitest blanks CSS imports, so stand in a recognisable rule.
const css = vi.hoisted(() => '.menu-ink-probe { outline: none; }');
vi.mock('@/lib/menuInk.css?raw', () => ({default: css}));

const sheets = () => [...document.head.querySelectorAll('style')].filter((sheet) => sheet.textContent === css);

describe('ThemeProvider menu stylesheet', () => {
  it('adds no element of its own, so static pages hydrate', () => {
    expect(renderToString(<ThemeProvider>page</ThemeProvider>)).toBe('page');
    expect(render(<ThemeProvider>page</ThemeProvider>).container.innerHTML).toBe('page');
  });

  it('is in the head while mounted, and gone after', () => {
    const {unmount} = render(<ThemeProvider>page</ThemeProvider>);
    expect(sheets()).toHaveLength(1);
    unmount();
    expect(sheets()).toHaveLength(0);
  });
});
