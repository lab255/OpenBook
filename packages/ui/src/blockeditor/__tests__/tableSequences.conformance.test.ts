import {test} from 'vitest';
import {tablePrograms} from './extendedFixtures';
import {runPrograms} from './extendedHarness';

test('C1/C2 legacy table migration and structural sequences: 18 default / 1890 CI schedules', () => runPrograms(tablePrograms, true), 60_000);
