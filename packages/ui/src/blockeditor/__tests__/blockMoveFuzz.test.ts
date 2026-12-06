import {test} from 'vitest';
import {runMoveFuzz, runOnlineIdentityFuzz} from './moveFuzz';
test('Q1/Q3 no raw live ID disappears on any peer or reload across 3000 move fuzz seeds', () => runMoveFuzz(), 120_000);
test('R4 online identity survives moves, undo/redo, keeper deletion and reload across 300 seeds', () => runOnlineIdentityFuzz(), 120_000);
