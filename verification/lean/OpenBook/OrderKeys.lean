import Std

namespace OpenBook.OrderKeys

/-- ASCII base-62 digit values. Validation/encoding remain outside this core. -/
def ValidDigits (xs : List Nat) : Prop := ∀ x ∈ xs, x < 62

def NonzeroEnd (xs : List Nat) : Prop :=
  ∃ pre digit, xs = pre ++ [digit] ∧ 0 < digit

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

/-- midpoint(a,b): shared pre consumed a digit at a time, padding a with 0.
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
    · obtain ⟨pre, digit, h, positive⟩ := ih
      exact ⟨x :: pre, digit, by simp [h], positive⟩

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

theorem lex_nonempty {a b : List Nat} (h : LexLT a b) : b ≠ [] := by
  cases h <;> simp

theorem end_nonempty {a : List Nat} (h : NonzeroEnd a) : a ≠ [] := by
  obtain ⟨p, d, rfl, _⟩ := h
  simp

theorem end_cons (x : Nat) {a : List Nat} (h : NonzeroEnd a) :
    NonzeroEnd (x :: a) := by
  obtain ⟨p, d, rfl, hd⟩ := h
  exact ⟨x :: p, d, rfl, hd⟩

theorem end_tail {x : Nat} {xs : List Nat}
    (h : NonzeroEnd (x :: xs)) (ne : xs ≠ []) : NonzeroEnd xs := by
  obtain ⟨p, d, h, hd⟩ := h
  cases p with
  | nil => simp at h; exact False.elim (ne h.2)
  | cons z zs =>
    simp only [List.cons_append, List.cons.injEq] at h
    exact ⟨zs, d, h.2, hd⟩

theorem digits_tail {x : Nat} {xs : List Nat}
    (h : ValidDigits (x :: xs)) : ValidDigits xs := by
  intro d hd
  exact h d (by simp [hd])

theorem digits_cons {x : Nat} {xs : List Nat}
    (h : x < 62) (hs : ValidDigits xs) : ValidDigits (x :: xs) := by
  intro d hd
  simp only [List.mem_cons] at hd
  rcases hd with rfl | hd
  · exact h
  · exact hs d hd

theorem digits_single {x : Nat} (h : x < 62) : ValidDigits [x] := by
  intro d hd
  have eq : d = x := by simpa using hd
  subst d
  exact h

/-- Full finite-upper digit-list result. The lower sentinel may be empty;
    otherwise even a zero-ended lower list is safe. The upper must be canonical. -/
theorem between_correct (b : List Nat) : ∀ a,
    ValidDigits a → ValidDigits b → NonzeroEnd b → LexLT a b →
    LexLT a (between a b) ∧ LexLT (between a b) b ∧
      ValidDigits (between a b) ∧ NonzeroEnd (between a b) := by
  induction b with
  | nil =>
    intro a _ _ _ h
    exact False.elim (lex_nonempty h rfl)
  | cons y ys ih =>
    intro a va vb eb hab
    have hy : y < 62 := vb y (by simp)
    have vy := digits_tail vb
    cases a with
    | nil =>
      by_cases eq : 0 = y
      · subst y
        have ne : ys ≠ [] := by
          intro hz
          subst ys
          obtain ⟨p, d, h, hd⟩ := eb
          have len := congrArg List.length h
          simp at len
          have empty : p = [] := by cases p <;> simp_all
          subst p
          simp at h
          omega
        have ey := end_tail eb ne
        have hl : LexLT [] ys := by cases ys with
          | nil => contradiction
          | cons z zs => exact .empty
        obtain ⟨_, upper, valid, ending⟩ := ih [] va vy ey hl
        simp only [between, List.headD_nil, List.drop_nil]
        exact ⟨.empty, .tail upper, digits_cons (by omega) valid, end_cons 0 ending⟩
      · by_cases gap : 0 + 1 < y
        · have hm := roundedMid_between 0 y gap
          simp only [between, List.headD_nil, List.drop_nil, ite_eq_right eq, ite_eq_left gap]
          exact ⟨.empty, .head hm.2, digits_single (by omega),
            ⟨[], roundedMid 0 y, rfl, hm.1⟩⟩
        · cases ys with
          | nil =>
            simp only [between, List.headD_nil, List.drop_nil, ite_eq_right eq,
              ite_eq_right gap, List.isEmpty_nil, ↓reduceIte]
            exact ⟨.empty, .head (by omega),
              digits_cons (by omega) (above_valid [] va), end_cons 0 (above_nonzero [])⟩
          | cons z zs =>
            simp only [between, List.headD_nil, List.drop_nil, ite_eq_right eq,
              ite_eq_right gap, List.isEmpty_cons, Bool.false_eq_true, ↓reduceIte]
            exact ⟨.empty, .tail .empty, digits_single hy, ⟨[], y, rfl, by omega⟩⟩
    | cons x xs =>
      have vx := digits_tail va
      have hx : x < 62 := va x (by simp)
      by_cases eq : x = y
      · subst y
        have tails : LexLT xs ys := by
          cases hab with
          | head h => omega
          | tail h => exact h
        obtain ⟨lower, upper, valid, ending⟩ :=
          ih xs vx vy (end_tail eb (lex_nonempty tails)) tails
        simp only [between, List.headD_cons, List.drop_succ_cons, List.drop_zero]
        exact ⟨.tail lower, .tail upper, digits_cons hx valid, end_cons x ending⟩
      · have xy : x < y := by
          cases hab with
          | head h => exact h
          | tail _ => contradiction
        by_cases gap : x + 1 < y
        · have hm := roundedMid_between x y gap
          simp only [between, List.headD_cons, List.drop_succ_cons, List.drop_zero,
            ite_eq_right eq, ite_eq_left gap]
          exact ⟨.head hm.1, .head hm.2, digits_single (by omega),
            ⟨[], roundedMid x y, rfl, by omega⟩⟩
        · cases ys with
          | nil =>
            simp only [between, List.headD_cons, List.drop_succ_cons, List.drop_zero,
              ite_eq_right eq, ite_eq_right gap, List.isEmpty_nil, ↓reduceIte]
            exact ⟨.tail (above_greater xs), .head xy,
              digits_cons hx (above_valid xs vx), end_cons x (above_nonzero xs)⟩
          | cons z zs =>
            simp only [between, List.headD_cons, List.drop_succ_cons, List.drop_zero,
              ite_eq_right eq, ite_eq_right gap, List.isEmpty_cons, Bool.false_eq_true, ↓reduceIte]
            exact ⟨.head xy, .tail .empty, digits_single hy, ⟨[], y, rfl, by omega⟩⟩

/-- Optional upper endpoint law: none denotes the open upper sentinel. -/
def BelowUpper (key : List Nat) : Option (List Nat) → Prop
  | none => True
  | some upper => LexLT key upper

theorem keyBetween_correct (a b : Option (List Nat))
    (lowerValid : ValidDigits (a.getD []))
    (upperValid : ∀ upper, b = some upper → ValidDigits upper ∧ NonzeroEnd upper ∧
      LexLT (a.getD []) upper) :
    LexLT (a.getD []) (keyBetween a b) ∧ BelowUpper (keyBetween a b) b ∧
    ValidDigits (keyBetween a b) ∧ NonzeroEnd (keyBetween a b) := by
  cases b with
  | none => exact ⟨above_greater _, trivial, above_valid _ lowerValid, above_nonzero _⟩
  | some upper =>
    obtain ⟨valid, ending, ordered⟩ := upperValid upper rfl
    exact between_correct upper (a.getD []) lowerValid valid ending ordered

/-- Non-triviality witnesses: returning an endpoint breaks strictness; returning zero
    breaks the canonical-key invariant. These are kernel-checked negations. -/
theorem endpointNontrivialityWitness : ¬ (10 < (10 : Nat) ∧ (10 : Nat) < 12) := by omega

theorem zeroNontrivialityWitness : ¬ NonzeroEnd [0] := by
  rintro ⟨pre, digit, h, positive⟩
  have len := congrArg List.length h
  simp at len
  have empty : pre = [] := by cases pre <;> simp_all
  subst pre
  simp at h
  omega

theorem invalidDigitNontrivialityWitness : ¬ ValidDigits [62] := by
  intro h
  have impossible := h 62 (by simp)
  omega

theorem identicalKeyNontrivialityWitness : ¬ LexLT [10] [10] := by
  intro h
  cases h with
  | head h => omega
  | tail h => cases h

/-- Examples cover shared zero pre, adjacent digits with upper tail,
    extension of lower tail, open endpoints, and rounding upward. -/
theorem openEndpointsExample : keyBetween none none = [31] := by decide
theorem zeroPrefixExample : keyBetween none (some [0, 1]) = [0, 0, 31] := by decide
theorem borrowUpperExample : keyBetween (some [10]) (some [11, 1]) = [11] := by decide
theorem extendLowerExample : keyBetween (some [10, 61]) (some [11]) = [10, 61, 31] := by decide
theorem roundUpExample : keyBetween (some [10]) (some [13]) = [12] := by decide

end OpenBook.OrderKeys
