import OpenBook.TransitionSystem

namespace OpenBook.Idempotency

/-- A response abstracts status, exact serialized body, content type and location.
    Equality means byte-identical response data; fingerprints are opaque IDs. -/
structure Stored where
  fingerprint : Nat
  response : Nat
  deriving DecidableEq, Repr

inductive Phase where
  | idle
  | claimed (request fingerprint : Nat)
  | executed (request fingerprint response : Nat)
  | captured (request : Nat) (value : Stored)
  deriving DecidableEq, Repr

structure Cell where
  stored : Option Stored := none
  effects : Nat := 0
  phase : Phase := .idle
  replayed : Option Stored := none
  deriving DecidableEq, Repr

/-- One cell per actor-scope/key. Natural IDs allow arbitrarily many keys and
    request attempts; there is no fixed finite array or retry bound. -/
abbrev State := Nat → Cell

def safe (c : Cell) : Prop :=
  c.effects = (if c.stored.isSome then 1 else 0) ∧
  (c.replayed = none ∨ c.replayed = c.stored)

inductive CellStep : Cell → Cell → Prop where
  | claim (c : Cell) (request fingerprint : Nat)
      (free : c.stored = none) (idle : c.phase = .idle) :
      CellStep c {c with phase := .claimed request fingerprint, replayed := none}
  | execute (c : Cell) (request fingerprint response : Nat)
      (owns : c.phase = .claimed request fingerprint) :
      CellStep c {c with phase := .executed request fingerprint response}
  | capture (c : Cell) (request fingerprint response : Nat)
      (owns : c.phase = .executed request fingerprint response) :
      CellStep c {c with phase := .captured request ⟨fingerprint, response⟩}
  | commit (c : Cell) (request : Nat) (value : Stored)
      (owns : c.phase = .captured request value) (free : c.stored = none) :
      CellStep c ⟨some value, c.effects + 1, .idle, none⟩
  | abort (c : Cell) : CellStep c {c with phase := .idle, replayed := none}
  | retry (c : Cell) (value : Stored) (fingerprint : Nat)
      (present : c.stored = some value) (sameFingerprint : fingerprint = value.fingerprint) :
      CellStep c {c with replayed := some value}
  | reject (c : Cell) (value : Stored) (fingerprint : Nat)
      (present : c.stored = some value) (mismatch : fingerprint ≠ value.fingerprint) :
      CellStep c {c with replayed := none}

/-- Reconstruct only from committed storage; volatile ownership and replies vanish. -/
def reload (s : State) : State := fun k =>
  ⟨(s k).stored, (s k).effects, .idle, none⟩

def put (s : State) (k : Nat) (c : Cell) : State :=
  fun j => if j = k then c else s j

inductive Step : State → State → Prop where
  | action (s : State) (key : Nat) (c : Cell) :
      CellStep (s key) c → Step s (put s key c)
  | crash (s : State) : Step s (reload s)

abbrev system : TransitionSystem where
  State := State
  init := fun s => ∀ k, s k = ({} : Cell)
  step := Step

def Inv (s : State) : Prop := ∀ k, safe (s k)

theorem cell_preserved (c d : Cell) (h : safe c) (step : CellStep c d) : safe d := by
  cases step <;> simp_all [safe]

theorem reload_preserved (s : State) (h : Inv s) : Inv (reload s) := by
  intro k
  exact ⟨(h k).1, Or.inl rfl⟩

theorem ledger_invariant : Invariant system Inv := by
  apply inductiveInvariant
  · intro s initial k
    rw [initial k]
    simp [safe]
  · intro s t invariant step
    cases step with
    | action s key c edge =>
      intro k
      by_cases eq : k = key
      · subst k
        simpa [put] using cell_preserved (s key) c (invariant key) edge
      · simpa [put, eq] using invariant k
    | crash s => exact reload_preserved s invariant

theorem atMostOnce (s : State) (h : Reachable system s) (key : Nat) :
    (s key).effects ≤ 1 := by
  have hs := (ledger_invariant s h key).1
  split at hs <;> omega

theorem replayStored (s : State) (h : Reachable system s) (key : Nat) (value : Stored)
    (replayed : (s key).replayed = some value) : (s key).stored = some value := by
  have hs := (ledger_invariant s h key).2
  rcases hs with absent | stored
  · rw [replayed] at absent
    contradiction
  · exact stored.symm.trans replayed

theorem reload_agrees (s : State) (key : Nat) :
    (reload s key).stored = (s key).stored ∧ (reload s key).effects = (s key).effects := by
  exact ⟨rfl, rfl⟩

/-- Seeded fault: committing again without the empty-ledger guard doubles effects. -/
theorem doubleCommitMutation :
    ¬ safe (⟨some ⟨7, 42⟩, 2, .idle, none⟩ : Cell) := by unfold safe; decide

/-- Seeded fault: recomputing a different response on replay violates agreement. -/
theorem replayMutation :
    ¬ safe (⟨some ⟨7, 42⟩, 1, .idle, some ⟨7, 43⟩⟩ : Cell) := by unfold safe; decide

end OpenBook.Idempotency
