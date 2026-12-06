#!/usr/bin/env python3
"""Build in CI, rejecting admitted-declaration warnings even on exit zero."""
import re
import subprocess


def check_output(output):
    if re.search(r"declaration uses[^\n]*sorry", output, re.IGNORECASE):
        raise ValueError("build emitted an admitted-declaration warning")


def self_test():
    check_output("Build completed successfully")
    for text in ["warning: declaration uses `sorry`", "warning: declaration uses 'sorry'"]:
        try:
            check_output(text)
        except ValueError:
            continue
        raise AssertionError("admitted-declaration warning escaped")
    print("build warning checks: 1 acceptance, 2 rejection probes passed")


def main():
    self_test()
    run = subprocess.run(["lake", "build"], text=True, stdout=subprocess.PIPE,
                         stderr=subprocess.STDOUT)
    print(run.stdout, end="")
    check_output(run.stdout)
    raise SystemExit(run.returncode)


if __name__ == "__main__":
    main()
