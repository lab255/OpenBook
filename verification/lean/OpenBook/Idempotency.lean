import OpenBook.TransitionSystem

namespace OpenBook.Idempotency

structure Stored where
  fingerprint : Nat
  response : Nat
  deriving DecidableEq, Repr

inductive Outcome where
  | committed | aborted | rejected
  | replayed (observed : Stored) (returned : Nat)
  deriving DecidableEq, Repr

inductive Phase where
  | idle | waiting | executing
  | captured (response : Nat)
  | done (outcome : Outcome)
  deriving DecidableEq, Repr

def Active : Phase → Prop
  | .executing | .captured _ => True
  | _ => False

/-- One key, arbitrarily many concurrent request IDs. Fingerprints are immutable
    inputs to the system. `effects` counts durable effects in the current epoch. -/
structure State where
  phase : Nat → Phase := fun _ => .idle
  owner : Option Nat := none
  stored : Option Stored := none
  effects : Nat := 0
  epoch : Nat := 0

def replace (s : State) (r : Nat) (p : Phase) (owner : Option Nat)
    (stored : Option Stored) (effects : Nat) : State :=
  {s with
    phase := (fun q => if q = r then p else s.phase q)
    owner := owner
    stored := stored
    effects := effects}

def reload (s : State) : State :=
  {stored := s.stored, effects := s.effects, epoch := s.epoch}

/-- Only claim checks the unique-key rule. Commit has NO owner/empty-row guard.
    Waiting requests cannot execute until they acquire the unique key; after
    commit they resolve the committed fingerprint, after abort they can claim. -/
inductive Step (fp : Nat → Nat) : State → State → Prop where
  | beginRequest (s : State) (r : Nat) (idle : s.phase r = .idle) :
      Step fp s (replace s r .waiting s.owner s.stored s.effects)
  | claim (s : State) (r : Nat) (waiting : s.phase r = .waiting)
      (unique : s.owner = none) (empty : s.stored = none) :
      Step fp s (replace s r .executing (some r) s.stored s.effects)
  | capture (s : State) (r response : Nat) (executing : s.phase r = .executing) :
      Step fp s (replace s r (.captured response) s.owner s.stored s.effects)
  | commit (s : State) (r response : Nat) (captured : s.phase r = .captured response) :
      Step fp s (replace s r (.done .committed) none (some ⟨fp r, response⟩) (s.effects + 1))
  | abort (s : State) (r : Nat) (active : Active (s.phase r)) :
      Step fp s (replace s r (.done .aborted) none s.stored s.effects)
  | replay (s : State) (r : Nat) (v : Stored) (waiting : s.phase r = .waiting)
      (released : s.owner = none) (stored : s.stored = some v) (same : v.fingerprint = fp r) :
      Step fp s (replace s r (.done (.replayed v v.response)) s.owner s.stored s.effects)
  | reject (s : State) (r : Nat) (v : Stored) (waiting : s.phase r = .waiting)
      (released : s.owner = none) (stored : s.stored = some v) (different : v.fingerprint ≠ fp r) :
      Step fp s (replace s r (.done .rejected) s.owner s.stored s.effects)
  | purge (s : State) (v : Stored) (completed : s.stored = some v) :
      Step fp s {s with stored := none, effects := 0, epoch := s.epoch + 1}
  | crash (s : State) : Step fp s (reload s)

abbrev system (fp : Nat → Nat) : TransitionSystem where
  State := State
  init := (· = {})
  step := Step fp

structure Inv (fp : Nat → Nat) (s : State) : Prop where
  count : s.effects = (if s.stored.isSome then 1 else 0)
  exclusion : ∀ r, Active (s.phase r) → s.owner = some r ∧ s.stored = none
  replies : ∀ r v returned, s.phase r = .done (.replayed v returned) →
    v.fingerprint = fp r ∧ returned = v.response

theorem replace_preserved (fp : Nat → Nat) (s : State) (h : Inv fp s)
    (r : Nat) (p : Phase) (owner : Option Nat) (stored : Option Stored) (effects : Nat)
    (count : effects = (if stored.isSome then 1 else 0))
    (newActive : Active p → owner = some r ∧ stored = none)
    (others : ∀ q, q ≠ r → Active (s.phase q) → owner = some q ∧ stored = none)
    (reply : ∀ v returned, p = .done (.replayed v returned) →
      v.fingerprint = fp r ∧ returned = v.response) :
    Inv fp (replace s r p owner stored effects) := by
  refine ⟨count, ?_, ?_⟩
  · intro q active
    by_cases eq : q = r
    · subst q
      exact newActive (by simpa [replace] using active)
    · exact others q eq (by simpa [replace, eq] using active)
  · intro q v returned hr
    by_cases eq : q = r
    · subst q
      exact reply v returned (by simpa [replace] using hr)
    · exact h.replies q v returned (by simpa [replace, eq] using hr)

theorem exclusive (fp : Nat → Nat) (s : State) (h : Inv fp s)
    (r q : Nat) (hr : Active (s.phase r)) (hq : Active (s.phase q)) : r = q := by
  exact Option.some.inj ((h.exclusion r hr).1.symm.trans (h.exclusion q hq).1)

theorem retire_preserved (fp : Nat → Nat) (s : State) (h : Inv fp s)
    (r : Nat) (active : Active (s.phase r)) (p : Phase) (inactive : ¬ Active p)
    (noReply : ∀ v returned, p ≠ .done (.replayed v returned))
    (stored : Option Stored) (effects : Nat)
    (count : effects = (if stored.isSome then 1 else 0)) :
    Inv fp (replace s r p none stored effects) := by
  apply replace_preserved fp s h r p none stored effects count
  · intro hp; exact False.elim (inactive hp)
  · intro q ne hq
    exact False.elim (ne (exclusive fp s h q r hq active))
  · intro v returned hp; exact False.elim (noReply v returned hp)

theorem step_preserved (fp : Nat → Nat) (s t : State) (h : Inv fp s)
    (step : Step fp s t) : Inv fp t := by
  cases step with
  | beginRequest r idle =>
    apply replace_preserved fp s h r .waiting s.owner s.stored s.effects h.count
    · simp [Active]
    · intro q _ hq; exact h.exclusion q hq
    · simp
  | claim r waiting unique empty =>
    apply replace_preserved fp s h r .executing (some r) s.stored s.effects h.count
    · intro _; exact ⟨rfl, empty⟩
    · intro q _ hq
      have impossible := (h.exclusion q hq).1
      rw [unique] at impossible
      contradiction
    · simp
  | capture r response executing =>
    apply replace_preserved fp s h r (.captured response) s.owner s.stored s.effects h.count
    · intro _; exact h.exclusion r (by simp [executing, Active])
    · intro q _ hq; exact h.exclusion q hq
    · simp
  | commit r response captured =>
    have active : Active (s.phase r) := by simp [captured, Active]
    have empty := (h.exclusion r active).2
    have zero : s.effects = 0 := by simpa [empty] using h.count
    apply retire_preserved fp s h r active (.done .committed)
    · simp [Active]
    · simp
    · simp [zero]
  | abort r active =>
    apply retire_preserved fp s h r active (.done .aborted)
    · simp [Active]
    · simp
    · exact h.count
  | replay r v waiting released stored same =>
    apply replace_preserved fp s h r (.done (.replayed v v.response))
      s.owner s.stored s.effects h.count
    · simp [Active]
    · intro q _ hq; exact h.exclusion q hq
    · intro w returned eq
      cases eq
      exact ⟨same, rfl⟩
  | reject r v waiting released stored different =>
    apply replace_preserved fp s h r (.done .rejected) s.owner s.stored s.effects h.count
    · simp [Active]
    · intro q _ hq; exact h.exclusion q hq
    · simp
  | purge v completed =>
    refine ⟨rfl, ?_, h.replies⟩
    intro r active
    have empty := (h.exclusion r active).2
    rw [completed] at empty
    contradiction
  | crash =>
    refine ⟨h.count, ?_, ?_⟩
    · simp [reload, Active]
    · simp [reload]

theorem ledger_invariant (fp : Nat → Nat) : Invariant (system fp) (Inv fp) := by
  apply inductiveInvariant
  · intro s initial
    subst s
    constructor <;> simp [Active]
  · exact step_preserved fp

theorem atMostOnceBetweenPurges (fp : Nat → Nat) (s : State)
    (reachable : Reachable (system fp) s) : s.effects ≤ 1 := by
  have h := (ledger_invariant fp s reachable).count
  split at h <;> omega

theorem active_has_no_stored_row (fp : Nat → Nat) (s : State)
    (reachable : Reachable (system fp) s) (r : Nat) (active : Active (s.phase r)) :
    s.owner = some r ∧ s.stored = none :=
  (ledger_invariant fp s reachable).exclusion r active

theorem mutual_exclusion (fp : Nat → Nat) (s : State)
    (reachable : Reachable (system fp) s) (r q : Nat)
    (hr : Active (s.phase r)) (hq : Active (s.phase q)) : r = q :=
  exclusive fp s (ledger_invariant fp s reachable) r q hr hq

theorem failed_attempt_consumes_no_key (fp : Nat → Nat) (s : State)
    (reachable : Reachable (system fp) s) (r : Nat) (active : Active (s.phase r)) :
    (replace s r (.done .aborted) none s.stored s.effects).stored = none ∧
    (replace s r (.done .aborted) none s.stored s.effects).effects = 0 := by
  have empty := (active_has_no_stored_row fp s reachable r active).2
  exact ⟨empty, by simpa [replace, empty] using (ledger_invariant fp s reachable).count⟩

theorem purge_cannot_run_during_claim (fp : Nat → Nat) (s : State)
    (reachable : Reachable (system fp) s) (r : Nat) (active : Active (s.phase r)) :
    ∀ v, s.stored ≠ some v := by
  intro v
  rw [(active_has_no_stored_row fp s reachable r active).2]
  simp

theorem stored_row_blocks_execution (fp : Nat → Nat) (s : State)
    (reachable : Reachable (system fp) s) (v : Stored) (stored : s.stored = some v) :
    ∀ r, ¬ Active (s.phase r) := by
  intro r active
  have empty := (active_has_no_stored_row fp s reachable r active).2
  rw [stored] at empty
  contradiction

theorem replay_response_and_fingerprint (fp : Nat → Nat) (s : State)
    (reachable : Reachable (system fp) s) (r : Nat) (v : Stored) (returned : Nat)
    (reply : s.phase r = .done (.replayed v returned)) :
    v.fingerprint = fp r ∧ returned = v.response :=
  (ledger_invariant fp s reachable).replies r v returned reply

theorem same_fingerprint_replays_without_effect (fp : Nat → Nat) (s : State)
    (r : Nat) (v : Stored) (waiting : s.phase r = .waiting) (released : s.owner = none)
    (stored : s.stored = some v) (same : v.fingerprint = fp r) :
    let t := replace s r (.done (.replayed v v.response)) s.owner s.stored s.effects
    Step fp s t ∧ t.phase r = .done (.replayed v v.response) ∧
      t.effects = s.effects ∧ t.stored = s.stored := by
  exact ⟨.replay s r v waiting released stored same, by simp [replace], rfl, rfl⟩

theorem different_fingerprint_never_replays (fp : Nat → Nat) (s : State)
    (reachable : Reachable (system fp) s) (r : Nat) (v : Stored)
    (different : v.fingerprint ≠ fp r) :
    ∀ returned, s.phase r ≠ .done (.replayed v returned) := by
  intro returned reply
  exact different (replay_response_and_fingerprint fp s reachable r v returned reply).1

theorem reload_agrees (s : State) :
    (reload s).stored = s.stored ∧ (reload s).effects = s.effects ∧
      (reload s).epoch = s.epoch := ⟨rfl, rfl, rfl⟩

/-- Independent actor-scope/key cells, each with arbitrarily many request IDs. -/
abbrev Ledger := Nat → State

def putKey (s : Ledger) (key : Nat) (value : State) : Ledger :=
  fun k => if k = key then value else s k

inductive LedgerStep (fp : Nat → Nat → Nat) : Ledger → Ledger → Prop where
  | action (s : Ledger) (key : Nat) (t : State) :
      Step (fp key) (s key) t → LedgerStep fp s (putKey s key t)
  | crash (s : Ledger) : LedgerStep fp s (fun key => reload (s key))

abbrev ledgerSystem (fp : Nat → Nat → Nat) : TransitionSystem where
  State := Ledger
  init := fun s => ∀ key, s key = {}
  step := LedgerStep fp

theorem all_keys_invariant (fp : Nat → Nat → Nat) :
    Invariant (ledgerSystem fp) (fun s => ∀ key, Inv (fp key) (s key)) := by
  apply inductiveInvariant
  · intro s initial key
    rw [initial key]
    constructor <;> simp [Active]
  · intro s t h step
    cases step with
    | action key value edge =>
      intro k
      by_cases eq : k = key
      · subst k
        simpa [putKey] using step_preserved (fp key) (s key) value (h key) edge
      · simpa [putKey, eq] using h k
    | crash =>
      intro k
      exact step_preserved (fp k) (s k) (reload (s k)) (h k) (.crash (s k))

theorem all_keys_at_most_once_between_purges (fp : Nat → Nat → Nat) (s : Ledger)
    (reachable : Reachable (ledgerSystem fp) s) (key : Nat) : (s key).effects ≤ 1 := by
  have h := (all_keys_invariant fp s reachable key).count
  split at h <;> omega

/-- Real protocol mutant: a second request may claim despite a held unique key. -/
inductive BrokenStep : State → State → Prop where
  | normal {s t} : Step (fun _ => 7) s t → BrokenStep s t
  | claimWithoutUnique (s : State) (r : Nat) (waiting : s.phase r = .waiting)
      (empty : s.stored = none) :
      BrokenStep s (replace s r .executing (some r) s.stored s.effects)

abbrev brokenSystem : TransitionSystem where
  State := State
  init := (· = {})
  step := BrokenStep

def b0 : State := {}
def b1 := replace b0 0 .waiting none none 0
def b2 := replace b1 0 .executing (some 0) none 0
def b3 := replace b2 1 .waiting (some 0) none 0
def b4 := replace b3 1 .executing (some 1) none 0
def b5 := replace b4 0 (.captured 42) (some 1) none 0
def b6 := replace b5 1 (.captured 43) (some 1) none 0
def b7 := replace b6 0 (.done .committed) none (some ⟨7, 42⟩) 1
def b8 := replace b7 1 (.done .committed) none (some ⟨7, 43⟩) 2

theorem unique_rule_mutant_reachable : Reachable brokenSystem b8 ∧ b8.effects > 1 := by
  have h1 : Reachable brokenSystem b1 := .next (.initial rfl) (.normal (.beginRequest b0 0 rfl))
  have h2 : Reachable brokenSystem b2 := .next h1 (.normal (.claim b1 0 rfl rfl rfl))
  have h3 : Reachable brokenSystem b3 := .next h2 (.normal (.beginRequest b2 1 rfl))
  have h4 : Reachable brokenSystem b4 := .next h3 (.claimWithoutUnique b3 1 rfl rfl)
  have h5 : Reachable brokenSystem b5 := .next h4 (.normal (.capture b4 0 42 rfl))
  have h6 : Reachable brokenSystem b6 := .next h5 (.normal (.capture b5 1 43 rfl))
  have h7 : Reachable brokenSystem b7 := .next h6 (.normal (.commit b6 0 42 rfl))
  exact ⟨.next h7 (.normal (.commit b7 1 43 rfl)), by decide⟩

inductive ReplayBrokenStep : State → State → Prop where
  | normal {s t} : Step (fun _ => 7) s t → ReplayBrokenStep s t
  | corruptReplay (s : State) (r : Nat) (v : Stored) (waiting : s.phase r = .waiting)
      (stored : s.stored = some v) :
      ReplayBrokenStep s (replace s r (.done (.replayed v (v.response + 1))) s.owner s.stored s.effects)

abbrev replayBrokenSystem : TransitionSystem where
  State := State
  init := (· = {})
  step := ReplayBrokenStep

def c1 := replace b2 0 (.captured 42) (some 0) none 0
def c2 := replace c1 0 (.done .committed) none (some ⟨7, 42⟩) 1
def c3 := replace c2 1 .waiting none (some ⟨7, 42⟩) 1
def c4 := replace c3 1 (.done (.replayed ⟨7, 42⟩ 43)) none (some ⟨7, 42⟩) 1

theorem replay_mutant_reachable : Reachable replayBrokenSystem c4 ∧ ¬ Inv (fun _ => 7) c4 := by
  have h1 : Reachable replayBrokenSystem b1 := .next (.initial rfl) (.normal (.beginRequest b0 0 rfl))
  have h2 : Reachable replayBrokenSystem b2 := .next h1 (.normal (.claim b1 0 rfl rfl rfl))
  have h3 : Reachable replayBrokenSystem c1 := .next h2 (.normal (.capture b2 0 42 rfl))
  have h4 : Reachable replayBrokenSystem c2 := .next h3 (.normal (.commit c1 0 42 rfl))
  have h5 : Reachable replayBrokenSystem c3 := .next h4 (.normal (.beginRequest c2 1 rfl))
  refine ⟨.next h5 (.corruptReplay c3 1 ⟨7, 42⟩ rfl rfl), ?_⟩
  intro h
  have bad := (h.replies 1 ⟨7, 42⟩ 43 rfl).2
  contradiction

end OpenBook.Idempotency
