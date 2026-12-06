import OpenBook.TransitionSystem

namespace OpenBook.MirrorGuard

structure State where
  version : Nat := 0
  timestamp : Nat := 0
  pending : Option (Nat × Nat) := none
  receipt : Option (Nat × Nat) := none
  deriving DecidableEq, Repr

inductive Action where
  | beginImport
  | commitWrite (timestamp : Nat)
  | finishImport
  deriving DecidableEq, Repr

/-- `true` uses a hypothetical atomic version CAS. `false` uses the production
    timestamp decision `not (current.updatedAt > base)`. Content is divergent.
    Receipt records (file base version, version actually overwritten). -/
def apply (versionGuard : Bool) (s : State) : Action → State
  | .beginImport => {s with pending := some (s.version, s.timestamp)}
  | .commitWrite timestamp => {s with version := s.version + 1, timestamp := timestamp}
  | .finishImport =>
    match s.pending with
    | none => s
    | some (base, stamp) =>
      if (if versionGuard then s.version = base else s.timestamp ≤ stamp) then
        {s with version := s.version + 1, pending := none, receipt := some (base, s.version)}
      else {s with pending := none}

abbrev system (versionGuard : Bool) : TransitionSystem where
  State := State
  init := (· = {})
  step := fun s t => ∃ a, t = apply versionGuard s a

def Safe (s : State) : Prop := ∀ base overwritten,
  s.receipt = some (base, overwritten) → base = overwritten

theorem version_preserved (s : State) (a : Action) (h : Safe s) : Safe (apply true s a) := by
  cases a with
  | beginImport => exact h
  | commitWrite _ => exact h
  | finishImport =>
    cases hp : s.pending with
    | none => simpa only [apply, hp] using h
    | some pair =>
      rcases pair with ⟨base, stamp⟩
      simp only [apply, hp, ↓reduceIte]
      split
      · rename_i guard
        intro b v receipt
        change some (base, s.version) = some (b, v) at receipt
        simp only [Option.some.injEq, Prod.mk.injEq] at receipt
        rcases receipt with ⟨rfl, rfl⟩
        exact guard.symm
      · exact h

/-- Definitional safety of the hypothetical atomic guard; no production M1 credit. -/
theorem version_no_unbased_overwrite : Invariant (system true) Safe := by
  apply inductiveInvariant
  · intro s initial
    subst s
    intro base overwritten impossible
    contradiction
  · intro s t hs step
    obtain ⟨a, rfl⟩ := step
    exact version_preserved s a hs

/-- The two operations overlap: import begins, another writer commits, import
    finishes. Equal timestamps lose the intervening version in this model. -/
def started : State := apply false {} .beginImport
def written : State := apply false started (.commitWrite 0)
def overwritten : State := apply false written .finishImport

theorem timestamp_counterexample :
    Reachable (system false) overwritten ∧ ¬ Safe overwritten := by
  constructor
  · exact .next (.next (.next (.initial rfl) ⟨.beginImport, rfl⟩)
      ⟨.commitWrite 0, rfl⟩) ⟨.finishImport, rfl⟩
  · intro h
    have impossible := h 0 1 rfl
    omega

end OpenBook.MirrorGuard
