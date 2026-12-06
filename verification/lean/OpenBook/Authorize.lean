import Std

namespace OpenBook.Authorize

inductive Via where | local | jws | pat | other deriving DecidableEq
inductive GuestAccess where | off | read | write deriving DecidableEq
inductive Role where | admin | viewer deriving DecidableEq
inductive Visibility where | publicPage | authenticated | members | restricted deriving DecidableEq
inductive Level where | read | write deriving DecidableEq

/-- Identifiers are opaque natural IDs. Email IDs are already lowercased.
    Empty ACL subject/email and principal email normalize to none (truthiness);
    defined empty owner/issuer strings retain an ID distinct from absence. -/
structure Principal where
  via : Via
  subject : Nat
  email : Option Nat

structure Entry where
  subject : Option Nat
  email : Option Nat
  issuer : Option Nat
  level : Level

structure Context where
  owner : Option Nat
  guests : GuestAccess
  role : Option Role
  visibility : Visibility
  emailAuthority : Option Nat
  emailAuthoritative : Bool

structure Decision where
  canRead : Bool
  canWrite : Bool
  reason : String
  deriving DecidableEq

def authenticated (p : Principal) : Bool := p.via == .jws || p.via == .pat

def entryMatches (p : Principal) (c : Context) (e : Entry) : Bool :=
  match e.subject with
  | some subject => authenticated p && subject == p.subject
  | none => match e.email, p.email with
    | some a, some b => c.emailAuthoritative && a == b && e.issuer == c.emailAuthority
    | _, _ => false

def matchAcl (p : Principal) (c : Context) : List Entry → Option Level
  | [] => none
  | e :: es =>
    if entryMatches p c e then
      if e.level == .write then some .write
      else if matchAcl p c es == some .write then some .write else some .read
    else matchAcl p c es

def scopeRead (p : Principal) (c : Context) (guestBlocked : Bool) : Bool :=
  match c.visibility with
  | .publicPage => !guestBlocked
  | .authenticated => authenticated p
  | .members => c.role.isSome
  | .restricted => false

/-- The claimed branch, with the same reason precedence as TypeScript. -/
def claimedDecision (localOwner owner admin viewer blocked scope : Bool)
    (acl : Option Level) : Decision :=
  let write := localOwner || owner || acl == some .write || admin
  let read := localOwner || owner || acl.isSome || admin || scope
  let reason := if localOwner then "local-owner"
    else if owner then "owner"
    else if acl == some .write then "acl-write"
    else if admin then "admin"
    else if acl == some .read then "acl-read"
    else if viewer then (if read then "viewer-readonly" else "no-grant")
    else if read then "visibility-scope"
    else if blocked then "guest-disabled" else "no-grant"
  ⟨read, write, reason⟩

def authorize (p : Principal) (c : Context) (acl : List Entry) : Decision :=
  let localOwner := p.via == .local
  let auth := authenticated p
  match c.owner with
  | none =>
    let privileged := auth || localOwner
    ⟨c.guests != .off || privileged, c.guests == .write || privileged, "legacy-guest-gate"⟩
  | some owner =>
    let blocked := !auth && !localOwner && c.guests == .off
    claimedDecision localOwner (auth && p.subject == owner)
      (c.role == some .admin) (c.role == some .viewer) blocked
      (scopeRead p c blocked) (matchAcl p c acl)

theorem claimed_write_read (l o a v b s : Bool) (acl : Option Level) :
    (claimedDecision l o a v b s acl).canWrite = true →
    (claimedDecision l o a v b s acl).canRead = true := by
  cases acl with
  | none => cases l <;> cases o <;> cases a <;> cases s <;> simp [claimedDecision]
  | some level =>
    cases level <;> cases l <;> cases o <;> cases a <;> cases s <;> simp [claimedDecision]

theorem write_implies_read (p : Principal) (c : Context) (acl : List Entry) :
    (authorize p c acl).canWrite = true → (authorize p c acl).canRead = true := by
  unfold authorize
  split
  · cases c.guests <;> simp
  · exact claimed_write_read _ _ _ _ _ _ _

theorem deny_by_default (p : Principal) (c : Context) (acl : List Entry)
    (owner : Nat) (claimed : c.owner = some owner)
    (notLocal : p.via ≠ .local) (notOwner : (authenticated p && (p.subject == owner)) = false)
    (notAdmin : c.role ≠ some .admin) (noAcl : matchAcl p c acl = none)
    (noScope : scopeRead p c (!authenticated p && !(p.via == .local) && c.guests == .off) = false) :
    (authorize p c acl).canRead = false ∧ (authorize p c acl).canWrite = false := by
  simp [authorize, claimed, claimedDecision, notLocal, notOwner, notAdmin, noAcl] at *
  exact noScope

theorem unclaimed_default_deny (p : Principal) (c : Context) (acl : List Entry)
    (unclaimed : c.owner = none) (off : c.guests = .off)
    (notLocal : p.via ≠ .local) (notAuthenticated : authenticated p = false) :
    (authorize p c acl).canRead = false ∧ (authorize p c acl).canWrite = false := by
  simp [authorize, unclaimed, off, notLocal, notAuthenticated]

theorem guest_matches_none (p : Principal) (c : Context) (e : Entry)
    (guest : p.via = .other) (noEmail : c.emailAuthoritative = false) :
    entryMatches p c e = false := by
  unfold entryMatches
  split
  · simp [authenticated, guest]
  · split <;> simp [noEmail]

theorem guest_acl_none (p : Principal) (c : Context) (acl : List Entry)
    (guest : p.via = .other) (noEmail : c.emailAuthoritative = false) :
    matchAcl p c acl = none := by
  induction acl with
  | nil => rfl
  | cons e es ih => simp [matchAcl, guest_matches_none p c e guest noEmail, ih]

/-- Guest safety requires the caller-resolved context: no roster role or
    authoritative email for an unauthenticated principal. -/
theorem claimed_guest_never_writes (p : Principal) (c : Context) (acl : List Entry)
    (owner : Nat) (claimed : c.owner = some owner) (guest : p.via = .other)
    (noRole : c.role = none) (noEmail : c.emailAuthoritative = false) :
    (authorize p c acl).canWrite = false := by
  simp [authorize, claimed, authenticated, guest, noRole,
    guest_acl_none p c acl guest noEmail, claimedDecision]

theorem email_requires_authority (p : Principal) (c : Context) (e : Entry)
    (noSubject : e.subject = none) (notAuthoritative : c.emailAuthoritative = false) :
    entryMatches p c e = false := by
  simp only [entryMatches, noSubject]
  split <;> simp [notAuthoritative]

theorem email_requires_pinned_issuer (p : Principal) (c : Context) (e : Entry)
    (noSubject : e.subject = none) (wrongIssuer : e.issuer ≠ c.emailAuthority) :
    entryMatches p c e = false := by
  simp only [entryMatches, noSubject]
  split <;> simp [wrongIssuer]

/-- Inserting/removing an entry that cannot match this principal at any position
    leaves the ACL result unchanged, for lists of arbitrary length. -/
theorem acl_locality (p : Principal) (c : Context) (before after : List Entry)
    (e : Entry) (unrelated : entryMatches p c e = false) :
    matchAcl p c (before ++ e :: after) = matchAcl p c (before ++ after) := by
  induction before with
  | nil => simp [matchAcl, unrelated]
  | cons head tail ih => simp only [List.cons_append, matchAcl]; rw [ih]

theorem decision_locality (p : Principal) (c : Context) (before after : List Entry)
    (e : Entry) (unrelated : entryMatches p c e = false) :
    authorize p c (before ++ e :: after) = authorize p c (before ++ after) := by
  simp only [authorize, acl_locality p c before after e unrelated]

/-- Catalogue A5: a different subject cannot affect the decision, regardless
    of ACL length, entry level, or any email fields attached to that entry. -/
theorem other_subject_locality (p : Principal) (c : Context) (before after : List Entry)
    (e : Entry) (other : Nat) (subject : e.subject = some other) (different : other ≠ p.subject) :
    authorize p c (before ++ e :: after) = authorize p c (before ++ after) := by
  apply decision_locality
  simp [entryMatches, subject, different]

def WellFormedEmail (c : Context) : Prop :=
  c.emailAuthoritative = true → c.emailAuthority.isSome = true

theorem unauthorized_email_decision_locality (p : Principal) (c : Context)
    (before after : List Entry) (e : Entry) (noSubject : e.subject = none)
    (noAuthority : c.emailAuthoritative = false) :
    authorize p c (before ++ e :: after) = authorize p c (before ++ after) :=
  decision_locality p c before after e (email_requires_authority p c e noSubject noAuthority)

theorem wrong_issuer_decision_locality (p : Principal) (c : Context)
    (before after : List Entry) (e : Entry) (noSubject : e.subject = none)
    (wrongIssuer : e.issuer ≠ c.emailAuthority) :
    authorize p c (before ++ e :: after) = authorize p c (before ++ after) :=
  decision_locality p c before after e (email_requires_pinned_issuer p c e noSubject wrongIssuer)

theorem missing_issuer_decision_locality (p : Principal) (c : Context)
    (before after : List Entry) (e : Entry) (noSubject : e.subject = none)
    (missing : e.issuer = none) (wellFormed : WellFormedEmail c) :
    authorize p c (before ++ e :: after) = authorize p c (before ++ after) := by
  cases auth : c.emailAuthoritative with
  | false => exact unauthorized_email_decision_locality p c before after e noSubject auth
  | true =>
    apply wrong_issuer_decision_locality p c before after e noSubject
    have present := wellFormed auth
    intro eq
    rw [missing] at eq
    rw [← eq] at present
    contradiction

/-- Non-triviality witnesses are checked against the same predicates as the laws. -/
def guest : Principal := ⟨.other, 1, none⟩
def signedIn : Principal := ⟨.jws, 1, some 3⟩
def context : Context := ⟨some 0, .off, none, .restricted, some 0, false⟩
def unrelatedEntry : Entry := ⟨some 2, none, none, .write⟩

def writeWithoutRead : Decision :=
  {authorize guest context [] with canWrite := true, canRead := false}

theorem writeReadNontrivialityWitness :
    ¬ (writeWithoutRead.canWrite = true → writeWithoutRead.canRead = true) := by decide

def defaultGrant : Decision := {authorize guest context [] with canWrite := true}

theorem defaultGrantNontrivialityWitness :
    (authorize guest context []).canWrite = false ∧ defaultGrant.canWrite ≠ false := by decide

/-- A non-triviality witness ignores the principal when selecting an ACL grant. -/
def ignoreSubjectAcl : List Entry → Option Level
  | [] => none
  | e :: _ => some e.level

def ignoreSubjectDecision (acl : List Entry) : Decision :=
  claimedDecision false false false false false false (ignoreSubjectAcl acl)

theorem localityNontrivialityWitness :
    (authorize signedIn context [unrelatedEntry]).canWrite = false ∧
    ignoreSubjectDecision [unrelatedEntry] ≠ ignoreSubjectDecision [] := by decide

theorem guestAdminNontrivialityWitness :
    (authorize guest context []).canWrite = false ∧
    (authorize guest {context with role := some .admin} []).canWrite = true := by decide

theorem emailAuthorityNontrivialityWitness :
    entryMatches signedIn context ⟨none, some 3, some 0, .write⟩ = false ∧
    entryMatches signedIn {context with emailAuthoritative := true}
      ⟨none, some 3, some 0, .write⟩ = true := by decide

theorem emailIssuerNontrivialityWitness :
    entryMatches signedIn {context with emailAuthoritative := true}
      ⟨none, some 3, some 1, .write⟩ = false ∧
    entryMatches signedIn {context with emailAuthoritative := true, emailAuthority := some 1}
      ⟨none, some 3, some 1, .write⟩ = true := by decide

theorem missingAuthorityNontrivialityWitness :
    (authorize signedIn {context with emailAuthoritative := true, emailAuthority := none}
      [⟨none, some 3, none, .write⟩]).canWrite = true := by decide

end OpenBook.Authorize
