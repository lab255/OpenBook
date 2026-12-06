import {test} from 'vitest';
import {blockPrograms} from './extendedFixtures';
import {runPrograms} from './extendedHarness';

test('C1/C2 block sequences: 18 default / 1890 CI schedules, two ops per peer in CI', () => runPrograms(blockPrograms, false), 60_000);
