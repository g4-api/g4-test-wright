"""G4 Test Wright - streaming test runner.

Runs the given test node ids with pytest and streams one fenced JSON event per
test as it starts/finishes, so the app can update badges live. Events are written
to stdout, on their own line, between MARK sentinels and interleaved with pytest's
normal (raw) output:

    @@G4_EVT@@{"type":"start","id":"tests/x.py::t"}@@G4_EVT@@
    @@G4_EVT@@{"type":"result","id":"tests/x.py::t","outcome":"passed","duration":0.12,"longrepr":""}@@G4_EVT@@

The Node side reads stdout line by line: fenced lines are events; everything else
is raw pytest output forwarded to the console.

Usage:  python run_pytest.py <rootdir> <junitPath|""> <0|1 parallel> <alluredir|""> <nodeid...>

The node ids are relative to <rootdir>; the caller spawns this with cwd=<rootdir>
and we pin --rootdir so the run's report node ids match what discovery recorded.
"""

import json
import sys

# Sentinel the Node side matches to pull events out of the interleaved stdout.
MARK = "@@G4_EVT@@"


def _send(event):
    # Leading newline guarantees the marker starts its own line even if pytest
    # just wrote a partial line; trailing newline + flush makes it readable live.
    sys.stdout.write("\n" + MARK + json.dumps(event) + MARK + "\n")
    sys.stdout.flush()


def main():
    rootdir = sys.argv[1] if len(sys.argv) > 1 else ""
    junit_path = sys.argv[2] if len(sys.argv) > 2 else ""
    parallel = (sys.argv[3] if len(sys.argv) > 3 else "0") == "1"
    allure_dir = sys.argv[4] if len(sys.argv) > 4 else ""
    node_ids = sys.argv[5:]

    try:
        import pytest
    except Exception:
        _send({"type": "result", "id": "(pytest)", "outcome": "error",
               "duration": 0, "longrepr": "pytest is not installed in this interpreter."})
        return 0

    class Reporter:
        def __init__(self):
            self.started = set()
            self.emitted = set()

        # xdist forwards logreport to the controller, so this works in both modes.
        def pytest_runtest_logreport(self, report):
            node_id = report.nodeid.replace("\\", "/")

            # Emit a one-time "start" the first time we see any phase of a test.
            if node_id not in self.started:
                self.started.add(node_id)
                _send({"type": "start", "id": node_id})

            # Emit the terminal verdict exactly once per test.
            if node_id in self.emitted:
                return

            outcome = None
            if report.when == "setup" and report.outcome != "passed":
                # A failed/skipped setup is the test's verdict (error or skip).
                outcome = "skipped" if report.skipped else "error"
            elif report.when == "call":
                outcome = report.outcome  # passed | failed | skipped

            if outcome is not None:
                self.emitted.add(node_id)
                longrepr = "" if report.outcome == "passed" else str(report.longrepr or "")
                _send({
                    "type": "result",
                    "id": node_id,
                    "outcome": outcome,
                    "duration": getattr(report, "duration", 0) or 0,
                    "longrepr": longrepr
                })

    # Assemble pytest args. --color=no keeps the raw output ANSI-free.
    args = [*node_ids, "--color=no", "-p", "no:cacheprovider"]
    # Pin the rootdir so node ids resolve against (and report as) the same base
    # that discovery used.
    if rootdir:
        args += ["--rootdir", rootdir]
    if junit_path:
        args += ["--junitxml", junit_path]

    # Emit Allure results only when the allure-pytest plugin is importable;
    # otherwise --alluredir would be an unrecognized argument and fail the run.
    if allure_dir:
        try:
            import allure_pytest  # noqa: F401
            args += ["--alluredir", allure_dir]
        except Exception:
            print("note: allure-pytest not installed; skipping --alluredir.")

    # Honor parallelism only when pytest-xdist is importable.
    if parallel:
        try:
            import xdist  # noqa: F401
            args += ["-n", "auto"]
        except Exception:
            print("note: pytest-xdist not installed; running sequentially.")

    try:
        pytest.main(args, plugins=[Reporter()])
    except SystemExit as exc:  # pragma: no cover - defensive
        return int(exc.code or 0)
    except Exception as exc:  # pragma: no cover - defensive
        print(f"run error: {exc!r}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
