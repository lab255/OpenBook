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


def code_only(source):
    # Preserve line breaks while removing strings, line comments and nested
    # block comments. The inventory therefore ignores documentation examples.
    out, i, depth = [], 0, 0
    while i < len(source):
        if depth:
            if source.startswith("/-", i):
                depth += 1; i += 2
            elif source.startswith("-/", i):
                depth -= 1; i += 2
            else:
                out.append("\n" if source[i] == "\n" else " "); i += 1
        elif source.startswith("/-", i):
            depth = 1; i += 2
        elif source.startswith("--", i):
            end = source.find("\n", i)
            i = len(source) if end < 0 else end
        elif source[i] == '"':
            i += 1
            while i < len(source) and source[i] != '"':
                if source[i] == "\\": i += 1
                i += 1
            i += 1
            out.append(" ")
        else:
            out.append(source[i]); i += 1
    if depth:
        raise ValueError("unclosed Lean comment")
    return "".join(out)


def inventory():
    found = []
    for path in sorted((ROOT / "OpenBook").glob("*.lean")):
        source = code_only(path.read_text())
        namespaces = []
        count = 0
        for line in source.splitlines():
            if match := re.fullmatch(r"\s*namespace ([A-Za-z_][A-Za-z_0-9.]*)\s*", line):
                namespaces.append(match[1])
            elif re.fullmatch(r"\s*end(?: [A-Za-z_][A-Za-z_0-9.]*)?\s*", line):
                if not namespaces: raise ValueError(f"unsupported end in {path}")
                namespaces.pop()
            elif match := re.match(r"^theorem ([A-Za-z_][A-Za-z_0-9]*)\b", line):
                found.append(".".join([*namespaces, match[1]]))
                count += 1
        # Fail closed on anonymous examples, private/qualified/multiline theorem
        # declarations or syntax this small inventory cannot understand.
        if re.search(r"\bexample\b", source):
            raise ValueError(f"name anonymous examples before auditing: {path}")
        if count != len(re.findall(r"\btheorem\b", source)) or namespaces:
            raise ValueError(f"unsupported theorem/namespace syntax: {path}")
    if len(found) != len(set(found)):
        raise ValueError("duplicate source declaration")
    return set(found)


def check_inventory(names):
    declared = inventory()
    if set(names) != declared:
        raise ValueError(f"headline coverage: missing={sorted(declared - set(names))}, "
                         f"stale={sorted(set(names) - declared)}")


def main():
    self_test()
    names = (ROOT / "headlines.txt").read_text().splitlines()
    if not names or len(set(names)) != len(names):
        raise ValueError("headline list must be nonempty and unique")
    if any(not re.fullmatch(r"[A-Za-z_][A-Za-z_0-9.]*", name) for name in names):
        raise ValueError("invalid headline name")
    check_inventory(names)
    try:
        check_inventory(names[1:])
    except ValueError:
        pass
    else:
        raise AssertionError("missing-headline probe escaped")
    print("inventory rejection probe passed")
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
