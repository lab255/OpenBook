// @ts-expect-error -- Vitest runs in Node; the browser package omits Node ambient types.
import {readFileSync} from 'node:fs';
// @ts-expect-error -- Vitest runs in Node; the browser package omits Node ambient types.
import {createRequire} from 'node:module';
import {act, cleanup, fireEvent, render, screen} from '@testing-library/react';
import {afterEach, expect, it, vi} from 'vitest';
// Imported here so the hand-over below doesn't wait for a cold module.
import '../able/controls';
import {loadChoiceControls, Segmented} from '../choice-controls';

afterEach(cleanup);

it('works before Able loads, then hands over with focus and the choice kept', async () => {
  const onChange = vi.fn();
  render(<Segmented label="Size" value={2} onChange={onChange} options={[{value: 1, label: 'Small'}, {value: 2, label: 'Large'}]} />);
  fireEvent.click(screen.getByRole('button', {name: 'Small'}));
  expect(onChange).toHaveBeenLastCalledWith(1);
  screen.getByRole('button', {name: 'Large'}).focus();

  await act(loadChoiceControls);
  expect(screen.getByRole('radiogroup', {name: 'Size'})).toBeTruthy();
  const large = screen.getByRole('radio', {name: 'Large'}) as HTMLInputElement;
  expect(large.checked).toBe(true);
  expect(document.activeElement).toBe(large);
  fireEvent.click(screen.getByRole('radio', {name: 'Small'}));
  // The caller's own type comes back, not the string a radio carries.
  expect(onChange).toHaveBeenLastCalledWith(1);
});

it('takes every colour these controls read from OpenBook', () => {
  const parts = createRequire(import.meta.url).resolve('@able.online/design/package.json').replace('package.json', 'dist/styles/parts');
  const read = ['SegmentedControl', 'ChoiceGroup', 'Checkbox', 'Radio'].map((name) => readFileSync(`${parts}/${name}.css`, 'utf8')).join('');
  const ours = readFileSync('src/components/ui/able/controls.css', 'utf8');
  const colours = [...read.matchAll(/var\((--able-color-[\w-]+)/g)].map(([, name]) => name);
  expect(colours.length).toBeGreaterThan(0);
  const missing = new Set(colours.filter((name) => !ours.includes(`${name}:`)));
  expect([...missing]).toEqual([]);
});
