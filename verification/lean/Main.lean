import OpenBook

open OpenBook

abbrev toggle : TransitionSystem where
  State := Bool
  init := (· = false)
  step := fun s t => t = !s

def finiteToggle : FiniteInstance toggle where
  allStates := [false, true]
  covers := by intro s; cases s <;> simp
  eqDec := inferInstance
  initDec := inferInstance
  stepDec := inferInstance

def main : IO Unit := do
  let result := enumerate toggle finiteToggle 3
  if !result.complete || result.stateCount != 2 || result.transitions != 2 then
    throw (IO.userError "toggle: expected complete=true, states=2, transitions=2")
  let truncated := enumerate toggle finiteToggle 0
  if truncated.complete then
    throw (IO.userError "zero-fuel search must be incomplete")
  IO.println s!"toggle fuel=3 complete={result.complete} states={result.stateCount} transitions={result.transitions}"
  IO.println "zero-fuel non-triviality witness: incomplete as required"
  if MirrorGuard.overwritten.receipt != some (0, 1) then
    throw (IO.userError "KNOWN VIOLATION M1 equal timestamp model: counterexample disappeared; review registry and replace with safety test")
  IO.println "KNOWN VIOLATION M1 equal timestamp model: beginImport -> commitWrite(timestamp=0) -> finishImport; receipt=(0,1)"
