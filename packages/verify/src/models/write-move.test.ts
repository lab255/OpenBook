import {expect, test} from 'vitest';
import {assertHolds, assertViolates, explore} from '../explore';
import {moveRaceModel} from './write-move';

for (const serialized of [false, true]) {
  test(`${serialized ? 'W3 serialization probe' : 'KNOWN VIOLATION W3-PG'}: two opposite moves, two roots`, () => {
    const result = explore(moveRaceModel({serialized}));
    expect(result.complete).toBe(true);
    console.info(result.model, {states: result.states, transitions: result.transitions});
    if (serialized) assertHolds(result);
    else {
      expect(assertViolates(result, 'W3').trace.map(step => step.action)).toEqual([
        null, '0.check-cycle', '1.check-cycle', '0.move', '1.move',
      ]);
    }
  });
}
