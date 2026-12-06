import {test} from 'vitest';
import {runCanvasSchedules} from './generatedHarness';

test('C7 reorder/edit schedules (120 default / 3390 CI), client ids [20, 10]', () => runCanvasSchedules({clientIds: [20, 10], actions: ['reorder', 'edit']}), 60_000);
