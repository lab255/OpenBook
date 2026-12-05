import Std

namespace OpenBook.OrderKeys

/-- ASCII base-62 digit values. Validation/encoding remain outside this core. -/
def ValidDigits (xs : List Nat) : Prop := ∀ x ∈ xs, x < 62

def NonzeroEnd (xs : List Nat) : Prop :=
  ∃ prefix digit, xs = prefix ++ [digit] ∧ 0 < digit

/-- Strict lexicographic order, including the empty lower sentinel. -/
inductive LexLT : List Nat → List Nat → Prop where
  | empty {y ys} : LexLT [] (y :: ys)
  | head {x y xs ys} : x < y → LexLT (x :: xs) (y :: ys)
  | tail {x xs ys} : LexLT xs ys → LexLT (x :: xs) (x :: ys)

/-- Math.round((a+b)/2) for nonnegative integer digits. -/
def roundedMid (a b : Nat) : Nat := (a + b + 1) / 2

theorem roundedMid_between (a b : Nat) (gap : a + 1 < b) :
    a < roundedMid a b ∧ roundedMid a b < b := by
  unfold roundedMid
  omega

theorem roundedMid_nonzero (a b : Nat) (gap : a + 1 < b) :
    0 < roundedMid a b := by
  have := (roundedMid_between a b gap).1
  omega

/-- midpoint(a, null): open upper endpoint, structurally recursive on a. -/
def above : List Nat → List Nat
  | [] => [31]
  | x :: xs => if x + 1 < 62 then [roundedMid x 62] else x :: above xs

/-- midpoint(a,b): shared prefix consumed a digit at a time, padding a with 0.
    The empty b case is an internal totalization; valid calls never reach it. -/
def between (a : List Nat) : List Nat → List Nat
  | [] => above a
  | y :: ys =>
    let x := a.headD 0
    let xs := a.drop 1
    if x = y then y :: between xs ys
    else if x + 1 < y then [roundedMid x y]
    else if ys.isEmpty then x :: above xs
    else [y]

def keyBetween (a b : Option (List Nat)) : List Nat :=
  match b with
  | none => above (a.getD [])
  | some b => between (a.getD []) b

theorem above_nonzero (a : List Nat) : NonzeroEnd (above a) := by
  induction a with
  | nil => exact ⟨[], 31, rfl, by decide⟩
  | cons x xs ih =>
    simp only [above]
    split
    · exact ⟨[], roundedMid x 62, rfl, roundedMid_nonzero x 62 (by assumption)⟩
    · obtain ⟨prefix, digit, h, positive⟩ := ih
      exact ⟨x :: prefix, digit, by simp [h], positive⟩

theorem above_greater (a : List Nat) : LexLT a (above a) := by
  induction a with
  | nil => exact .empty
  | cons x xs ih =>
    simp only [above]
    split
    · exact .head (roundedMid_between x 62 (by assumption)).1
    · exact .tail ih

theorem above_valid (a : List Nat) (valid : ValidDigits a) : ValidDigits (above a) := by
  induction a with
  | nil => simp [above, ValidDigits]
  | cons x xs ih =>
    have hx : x < 62 := valid x (by simp)
    have ht : ValidDigits xs := by
      intro d hd
      exact valid d (by simp [hd])
    simp only [above]
    split
    · intro d hd
      have eq : d = roundedMid x 62 := by simpa using hd
      subst d
      exact (roundedMid_between x 62 (by assumption)).2
    · intro d hd
      simp only [List.mem_cons] at hd
      rcases hd with rfl | hd
      · exact hx
      · exact ih ht d hd

/-- Mutation probes: returning an endpoint breaks strictness; returning zero
    breaks the canonical-key invariant. These are kernel-checked negations. -/
theorem endpointMutation : ¬ (10 < (10 : Nat) ∧ (10 : Nat) < 12) := by omega

theorem zeroMutation : ¬ NonzeroEnd [0] := by
  rintro ⟨prefix, digit, h, positive⟩
  have len := congrArg List.length h
  simp at len
  have empty : prefix = [] := List.length_eq_zero.mp (by omega)
  subst prefix
  simp at h
  omega

/-- Examples cover shared zero prefix, adjacent digits with upper tail,
    extension of lower tail, open endpoints, and rounding upward. -/
example : keyBetween none none = [31] := by decide
example : keyBetween none (some [0, 1]) = [0, 0, 31] := by decide
example : keyBetween (some [10]) (some [11, 1]) = [11] := by decide
example : keyBetween (some [10, 61]) (some [11]) = [10, 61, 31] := by decide
example : keyBetween (some [10]) (some [13]) = [12] := by decide

end OpenBook.OrderKeys
