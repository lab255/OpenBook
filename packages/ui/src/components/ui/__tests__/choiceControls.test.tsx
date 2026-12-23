// @ts-expect-error -- Vitest runs in Node; the browser package omits Node ambient types.
import {readFileSync} from 'node:fs';
// @ts-expect-error -- Vitest runs in Node; the browser package omits Node ambient types.
import {createRequire} from 'node:module';
// @ts-expect-error -- Vitest runs in Node; the browser package omits Node ambient types.
import {createHash} from 'node:crypto';
import {act, cleanup, fireEvent, render, screen, within} from '@testing-library/react';
import {afterEach, expect, it, vi} from 'vitest';
// Imported here so the hand-over below doesn't wait for a cold module.
import '../able/controls';
import {LevelPicker} from '@/components/appearance/AppearanceControls';
import {Checkbox, loadChoiceControls, RadioCards, Segmented} from '../choice-controls';

afterEach(cleanup);

it('works before Able loads, then hands over with focus and the choice kept', async () => {
  const onSize = vi.fn();
  const onEngine = vi.fn();
  const onCheck = vi.fn();
  render(
    <>
      <Segmented label="Size" value={2} onChange={onSize} options={[{value: 1, label: 'Small'}, {value: 2, label: 'Large'}]} />
      <RadioCards label="Engine" value="off" onChange={onEngine} options={[{value: 'off', label: 'Off'}, {value: 'local', label: 'Built-in', hint: 'Runs here'}]} />
      <Checkbox checked={false} onChange={onCheck} description="Can’t be undone">Overwrite</Checkbox>
    </>,
  );
  // Nothing has been awaited, so these are the native controls.
  expect(document.querySelector('.ob-able')).toBeNull();
  fireEvent.click(screen.getByRole('button', {name: 'Small'}));
  expect(onSize).toHaveBeenLastCalledWith(1);
  expect(screen.getByTitle('Large')).toBeTruthy();
  const cards = within(screen.getByRole('radiogroup', {name: 'Engine'}));
  expect((cards.getByRole('radio', {name: /Off/}) as HTMLInputElement).checked).toBe(true);
  fireEvent.click(cards.getByRole('radio', {name: /Built-in/}));
  expect(onEngine).toHaveBeenCalledExactlyOnceWith('local');
  fireEvent.click(screen.getByRole('checkbox', {name: /Overwrite/}));
  expect(onCheck).toHaveBeenCalledExactlyOnceWith(true);

  // A press under way finishes on the control it started on.
  const pressed = screen.getByRole('button', {name: 'Large'});
  pressed.focus();
  fireEvent.pointerDown(pressed);
  await act(() => new Promise((resolve) => setTimeout(resolve, 100)));
  expect(pressed.isConnected).toBe(true);
  fireEvent.pointerUp(pressed);
  await act(loadChoiceControls);

  const size = within(screen.getByRole('radiogroup', {name: 'Size'}));
  const large = size.getByRole('radio', {name: 'Large'}) as HTMLInputElement;
  expect(large.checked).toBe(true);
  expect(document.activeElement).toBe(large);
  expect(screen.getByTitle('Large')).toBeTruthy();
  fireEvent.click(size.getByRole('radio', {name: 'Small'}));
  // The caller's own type comes back, not the string a radio carries.
  expect(onSize).toHaveBeenLastCalledWith(1);
  expect(onSize).toHaveBeenCalledTimes(2);
});

it('leaves the Customise pane’s controls native, loaded or not', async () => {
  await act(loadChoiceControls);
  render(<LevelPicker native label="Strength" value={1} onChange={() => {}} labels={['Soft', 'Medium', 'Strong', 'Vivid']} />);
  expect(screen.getByRole('button', {name: 'Medium'}).getAttribute('aria-pressed')).toBe('true');
  expect(document.querySelector('.ob-able')).toBeNull();
  const pane = readFileSync('src/components/appearance/PageCustomiseBody.tsx', 'utf8');
  expect(pane.match(/<(?:Segmented|LevelPicker)\b(?!\s+native\b)/g)).toBeNull();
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

it('notices when Able changes the stylesheet we leave out', () => {
  const able = createRequire(import.meta.url).resolve('@able.online/design/package.json').replace('package.json', '');
  const core = createHash('sha256').update(readFileSync(`${able}dist/styles/core.css`)).digest('hex');
  // Changed? Read Able's diff of core.css, copy any rule these controls need into
  // ui/able/controls.css, then update both values together.
  expect([JSON.parse(readFileSync(`${able}package.json`, 'utf8')).version, core])
    .toEqual(['0.4.0', 'c139d308b5b68af8e4ddefac0122fce267d95cd12287821cabe9c6e889ba3920']);
});
