import {cleanup, render} from '@testing-library/react';
import {afterEach, expect, it, vi} from 'vitest';
import {SignedInNotice} from '../SignedInNotice';

const {showToast, account} = vi.hoisted(() => ({
  showToast: vi.fn(),
  account: {signedIn: null as {name: string | null} | null},
}));
vi.mock('@/components/ui/toast', () => ({showToast}));
vi.mock('@/providers/AccountProvider', () => ({useAccount: () => account}));
afterEach(cleanup);

it('names the person once for each sign-in, also when the layout mounts again', () => {
  const {rerender, unmount} = render(<SignedInNotice />);
  expect(showToast).not.toHaveBeenCalled();
  account.signedIn = {name: 'Mira Voss'};
  rerender(<SignedInNotice />);
  unmount();
  const again = render(<SignedInNotice />);
  expect(showToast.mock.calls).toEqual([[{message: 'Signed in as Mira Voss'}]]);
  account.signedIn = {name: null};
  again.rerender(<SignedInNotice />);
  expect(showToast).toHaveBeenLastCalledWith({message: 'You’re signed in'});
});
