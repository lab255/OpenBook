import {test} from 'vitest';
import {runCanvasSchedules} from './generatedHarness';

test('C7 reorder/edit schedules (120 default / 3390 CI), client ids [10, 20]', () => runCanvasSchedules({clientIds: [10, 20], actions: ['reorder', 'edit']}), 60_000);
