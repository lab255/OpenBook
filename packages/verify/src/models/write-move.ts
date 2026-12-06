import type {Model} from '../explore';

interface MoveState {
  parent: [number | null, number | null];
  phase: ('check' | 'write' | 'done')[];
  allowed: boolean[];
}
export function moveRaceModel({serialized = false}: {serialized?: boolean} = {}): Model<MoveState> {
  return {
    name: `opposite-moves(serialized=${serialized})`,
    init: () => [{parent: [null, null], phase: ['check', 'check'], allowed: [false, false]}],
    next: state => [0, 1].flatMap(actor => {
      const peer = 1 - actor;
      if (state.phase[actor] === 'done') return [];
      if (serialized && state.phase[peer] === 'write') return [];
      const next = structuredClone(state);
      if (state.phase[actor] === 'check') {
        // With two initially separate roots the proposed target is a descendant
        // precisely when the peer is already parented under this actor.
        next.allowed[actor] = state.parent[peer] !== actor;
        next.phase[actor] = 'write';
        return [{action: `${actor}.check-cycle`, state: next}];
      }
      if (state.allowed[actor]) next.parent[actor] = peer;
      next.phase[actor] = 'done';
      return [{action: `${actor}.move`, state: next}];
    }),
    invariants: {W3: state => !(state.parent[0] === 1 && state.parent[1] === 0)},
    terminal: state => state.phase.every(phase => phase === 'done'),
  };
}
