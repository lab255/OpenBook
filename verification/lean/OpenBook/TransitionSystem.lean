import Std

namespace OpenBook

structure TransitionSystem where
  State : Type
  init : State → Prop
  step : State → State → Prop

inductive Reachable (T : TransitionSystem) : T.State → Prop where
  | initial {s} : T.init s → Reachable T s
  | next {s t} : Reachable T s → T.step s t → Reachable T t

def Invariant (T : TransitionSystem) (inv : T.State → Prop) : Prop :=
  ∀ s, Reachable T s → inv s

theorem inductiveInvariant (T : TransitionSystem) (inv : T.State → Prop)
    (initial : ∀ s, T.init s → inv s)
    (preserved : ∀ s t, inv s → T.step s t → inv t) : Invariant T inv := by
  intro s reachable
  induction reachable with
  | initial h => exact initial _ h
  | next _ h ih => exact preserved _ _ ih h

/-- Finite instance supplied explicitly; the list must cover the state type.
    Completeness of this state universe is part of the input, not an assumption hidden
    in the enumeration algorithm. -/
structure FiniteInstance (T : TransitionSystem) where
  allStates : List T.State
  covers : ∀ s, s ∈ allStates
  eqDec : DecidableEq T.State
  initDec : DecidablePred T.init
  stepDec : DecidableRel T.step

structure Exploration (S : Type) where
  states : List S
  transitions : Nat
  complete : Bool
  deriving Repr

def Exploration.stateCount (r : Exploration S) : Nat := r.states.length

/-- A fuel bound limits expansion rounds. A fixed point is reported explicitly;
    exhausting the bound is never reported as a complete search. -/
def enumerate (T : TransitionSystem) (F : FiniteInstance T) (fuel : Nat) : Exploration T.State :=
  letI : DecidableEq T.State := F.eqDec
  letI : DecidablePred T.init := F.initDec
  letI : DecidableRel T.step := F.stepDec
  Id.run do
    let allStates := F.allStates.eraseDups
    let mut seen := allStates.filter (fun s => decide (T.init s))
    for _ in [:fuel] do
      let expanded := allStates.filter (fun t =>
        seen.contains t || seen.any (fun s => decide (T.step s t)))
      if expanded == seen then
        let edges := seen.foldl (fun n s =>
          n + (seen.filter (fun t => decide (T.step s t))).length) 0
        return ⟨seen, edges, true⟩
      seen := expanded
    return ⟨seen, 0, false⟩

/-- Non-triviality witness: omit preservation and the one-step counter escapes. -/
abbrev brokenCounter : TransitionSystem where
  State := Nat
  init := (· = 0)
  step := fun s t => t = s + 1

theorem preservationNontrivialityWitness :
    Reachable brokenCounter 1 ∧ ¬ (1 = (0 : Nat)) := by
  constructor
  · exact .next (.initial rfl) rfl
  · decide

end OpenBook
