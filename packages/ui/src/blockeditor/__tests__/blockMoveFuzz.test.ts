import {test} from 'vitest';
import {runMoveFuzz} from './moveFuzz';
test('Q1/Q3 no raw live ID disappears on any peer or reload across 3000 move fuzz seeds', () => runMoveFuzz(), 120_000);
