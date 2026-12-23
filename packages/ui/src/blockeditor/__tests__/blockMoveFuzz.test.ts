import {test} from 'vitest';
import {runMoveFuzz, runOnlineIdentityFuzz} from './moveFuzz';

// Independent seed ranges keep one slow run from exhausting a single timer.
for (const writable of [false, true]) {
  test.each(Array.from({length: 30}, (_, i) => 1 + i * 100))(
    `Q1/Q3 no raw live ID disappears on any peer or reload; repair=${writable}, 100 seeds from %i`,
    start => runMoveFuzz(undefined, 100, writable, start), 180_000);
}
test.each(Array.from({length: 30}, (_, i) => 1 + i * 10))(
  'R5 online identity survives observer undo/redo and re-conflict across six client orderings, 10 seeds from %i',
  start => runOnlineIdentityFuzz(undefined, 10, start), 300_000);
