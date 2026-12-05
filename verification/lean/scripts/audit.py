#!/usr/bin/env python3
"""Fail closed on missing output, unexpected axioms, or Lean errors."""
import pathlib
import re
import subprocess
import tempfile

ROOT = pathlib.Path(__file__).resolve().parents[1]
ALLOWED = {"propext", "Quot.sound", "Classical.choice"}


def validate(names, output):
    found = {}
    pattern = r"'([^']+)'\s+(?:depends on axioms:\s*\[([^\]]*)\]|does not depend on any axioms)"
    for match in re.finditer(pattern, output):
        name, axioms = match.groups()
        if name in found:
            raise ValueError(f"duplicate audit result: {name}")
        found[name] = {s.strip() for s in (axioms or "").split(",") if s.strip()}
    if set(found) != set(names):
        raise ValueError(f"audit coverage mismatch: expected {names}, got {sorted(found)}")
    for name, axioms in found.items():
        if axioms - ALLOWED:
            raise ValueError(f"{name}: forbidden axioms {sorted(axioms - ALLOWED)}")


def self_test():
    validate(["T"], "'T' depends on axioms: [propext, Quot.sound, Classical.choice]")
    validate(["T"], "'T' does not depend on any axioms")
    for bad in ["", "'T' depends on axioms: [sorryAx]", "'T' depends on axioms: [projectTrust]"]:
        try:
            validate(["T"], bad)
        except ValueError:
            continue
        raise AssertionError(f"audit mutation escaped: {bad}")
    print("audit parser: 2 acceptance cases and 3 rejection probes passed")


def main():
    self_test()
    names = (ROOT / "headlines.txt").read_text().splitlines()
    if not names or len(set(names)) != len(names):
        raise ValueError("headline list must be nonempty and unique")
    if any(not re.fullmatch(r"[A-Za-z_][A-Za-z_0-9.]*", name) for name in names):
        raise ValueError("invalid headline name")
    with tempfile.NamedTemporaryFile(mode="w", suffix=".lean", dir=ROOT) as source:
        source.write("import OpenBook\n" + "\n".join(f"#print axioms {name}" for name in names) + "\n")
        source.flush()
        run = subprocess.run(["lake", "env", "lean", source.name], cwd=ROOT, text=True,
                             stdout=subprocess.PIPE, stderr=subprocess.STDOUT)
    print(run.stdout, end="")
    if run.returncode:
        raise SystemExit(run.returncode)
    validate(names, run.stdout)
    print(f"axiom audit: {len(names)} headlines passed")


if __name__ == "__main__":
    main()
