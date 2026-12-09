import {expect, test} from 'vitest';
import {assertHolds, assertViolates, explore} from '../explore';
import {moveRaceModel} from './write-move';

for (const serialized of [false, true]) {
  test(`${serialized ? 'W3-PG serialized opposite moves preserve a forest' : 'W3-PG mutation without the moving-row lock'}: two opposite moves, two roots`, () => {
    const result = explore(moveRaceModel({serialized}));
    expect(result.complete).toBe(true);
    expect([result.states, result.transitions]).toEqual(serialized ? [9, 8] : [13, 14]);
    console.info(result.model, {states: result.states, transitions: result.transitions});
    if (serialized) assertHolds(result);
    else {
      expect(assertViolates(result, 'W3').trace.map(step => step.action)).toEqual([
        null, '0.check-cycle', '1.check-cycle', '0.move', '1.move',
      ]);
    }
  });
}
