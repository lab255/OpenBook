import desktop from '../../../../app/index.html?raw';
import web from '../../../../web/src/pages/_document.tsx?raw';
import {fireEvent, render} from '@testing-library/react';
import {renderToString} from 'react-dom/server';
import {describe, expect, it, vi} from 'vitest';
import {ThemeProvider, useTheme} from '../ThemeProvider';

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

describe('printing', () => {
  it('uses the light theme while a dark page prints', () => {
    const root = document.documentElement;
    const {unmount} = render(<ThemeProvider defaultColorMode="dark">page</ThemeProvider>);
    expect(root.className).toContain('dark');
    fireEvent(window, new Event('beforeprint'));
    expect(root.className).toContain('light');
    expect(root.className).not.toContain('dark');
    fireEvent(window, new Event('afterprint'));
    expect(root.className).toContain('dark');
    // A browser that never says the print has ended.
    fireEvent(window, new Event('beforeprint'));
    fireEvent.focus(window);
    expect(root.className).toContain('dark');
    unmount();
  });
});

describe('initial theme', () => {
  it('runs the same pre-paint script in desktop and web', () => {
    const script = desktop.split('</head>')[0].match(/<script>([\s\S]+?)<\/script>/)?.[1];
    expect(script?.trim().replace(/^ {6}/gm, '')).toBe(web.match(/const initialTheme = `([\s\S]+?)`/)![1]);
  });

  it.each(['unknown', 'blocked'])('uses system mode with %s storage and still accepts a change', (storage) => {
    function Toggle() {
      const {mode, setMode} = useTheme();
      return <button onClick={() => setMode('dark')}>{mode}</button>;
    }
    const blocked = () => { throw new Error('Storage unavailable'); };
    vi.stubGlobal('localStorage', {getItem: storage === 'blocked' ? blocked : () => 'unexpected', setItem: blocked});
    try {
      const {getByText, unmount} = render(<ThemeProvider><Toggle /></ThemeProvider>);
      fireEvent.click(getByText('system'));
      expect(getByText('dark')).toBeTruthy();
      unmount();
    } finally {
      vi.unstubAllGlobals();
    }
  });
});
