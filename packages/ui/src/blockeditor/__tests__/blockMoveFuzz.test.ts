import {test} from 'vitest';
import {runMoveFuzz, runOnlineIdentityFuzz} from './moveFuzz';
test('Q1/Q3 no raw live ID disappears on any peer or reload across 3000 move fuzz seeds', () => runMoveFuzz(), 120_000);
test('R5 online identity survives observer undo/redo and re-conflict across 300 seeds and six client orderings', () => runOnlineIdentityFuzz(), 300_000);
