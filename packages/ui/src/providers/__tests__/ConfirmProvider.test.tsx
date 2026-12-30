import '@/i18n/__tests__/loadCatalogs';
import {act, cleanup, fireEvent, render, screen} from '@testing-library/react';
import {afterEach, expect, it} from 'vitest';
import {Button} from '@/components/ui/button';
import {ConfirmProvider, useConfirm} from '../ConfirmProvider';

function Discard({answer}: {answer: (yes: boolean) => void}) {
  const confirm = useConfirm();
  return <Button onClick={() => void confirm({title: 'Discard these changes?', confirmText: 'Discard', destructive: true}).then(answer)}>Discard changes</Button>;
}
afterEach(cleanup);

it('a question about discarding starts on Cancel, so Enter pressed twice discards nothing', async () => {
  const answers: boolean[] = [];
  render(<ConfirmProvider><Discard answer={(yes) => answers.push(yes)} /></ConfirmProvider>);
  screen.getByRole('button').focus();
  await act(async () => { fireEvent.click(document.activeElement!); }); // what Enter does on a button
  const cancel = screen.getByRole('button', {name: 'Cancel'});
  expect(document.activeElement).toBe(cancel);
  // The ring that all buttons show, and only for the keyboard.
  expect(cancel.className).toContain('focus-visible:shadow-[var(--ring-control)]');
  await act(async () => { fireEvent.click(document.activeElement!); });
  expect(answers).toEqual([false]);
  expect(screen.queryByRole('dialog')).toBeNull();
});
