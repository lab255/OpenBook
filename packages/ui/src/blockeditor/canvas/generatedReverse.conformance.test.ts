import {test} from 'vitest';
import {runCanvasSchedules} from './generatedHarness';

test('C7 generated schedules (120 default / 3390 CI), descending client ids', () => runCanvasSchedules({clientIds: [20, 10], actions: ['append', 'erase']}), 60_000);
