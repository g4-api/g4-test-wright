"""G4 Test Wright - test collector.

Runs pytest in --collect-only mode and prints the collected tests as JSON to
stdout, fenced between MARK sentinels. The fence (plus `-p no:terminal`) keeps any
of pytest's own stray output from corrupting our payload, so the caller can read
the result straight from stdout with no temp file. The JSON shape matches what the
renderer's tree expects:
    { id, name, file, line, marks, status }

Usage:  python collect_pytest.py <folder> [kExpr]
"""

import json
import sys

# Sentinel the Node side splits on to extract our JSON from stdout.
MARK = "@@G4_COLLECT_JSON@@"


def _emit(obj):
    sys.stdout.write(MARK)
    json.dump(obj, sys.stdout)
    sys.stdout.write(MARK)
    sys.stdout.flush()


def main():
    folder = sys.argv[1] if len(sys.argv) > 1 else "."
    expr = sys.argv[2] if len(sys.argv) > 2 else ""

    result = {"tests": [], "errors": []}

    try:
        import pytest
    except Exception:
        result["fatal"] = (
            "pytest is not installed in this Python environment. "
            "Install it with: python -m pip install pytest"
        )
        _emit(result)
        return 0

    class Collector:
        # Runs after all collection + `-k`/`-m` deselection, so session.items is
        # the final filtered set.
        def pytest_collection_finish(self, session):
            # Record pytest's real rootdir so the run can execute from the same
            # anchor; node ids (and `file`) are relative to it.
            try:
                result["rootdir"] = str(session.config.rootpath)
            except Exception:
                result["rootdir"] = str(getattr(session.config, "rootdir", ""))

            for it in session.items:
                try:
                    line0 = it.location[1]
                except Exception:
                    line0 = 0
                # The node id is rootdir-relative; `file` is its path part (before
                # "::"), so the tree and the run target share one consistent base.
                node_id = it.nodeid.replace("\\", "/")
                rel = node_id.split("::", 1)[0]
                name = node_id.split("::", 1)[1] if "::" in node_id else it.name
                try:
                    marks = sorted(
                        {m.name for m in it.iter_markers() if m.name != "parametrize"}
                    )
                except Exception:
                    marks = []
                result["tests"].append(
                    {
                        "id": node_id,
                        "name": name,
                        "file": rel,
                        "line": (line0 or 0) + 1,
                        "marks": marks,
                        "status": "not-run",
                    }
                )

        # Called for each file/collector; capture import/collection failures.
        def pytest_collectreport(self, report):
            if report.failed:
                result["errors"].append(str(report.longrepr))

    # no:terminal silences pytest's own stdout so only our fenced JSON remains.
    # (-q is a terminal-plugin option, so it must not be passed alongside it.)
    args = ["--collect-only", "-p", "no:cacheprovider", "-p", "no:terminal", folder]
    if expr:
        args += ["-k", expr]

    try:
        code = pytest.main(args, plugins=[Collector()])
        result["exit"] = int(code)
    except SystemExit as exc:  # pragma: no cover - defensive
        result["exit"] = int(exc.code or 0)
    except Exception as exc:  # pragma: no cover - defensive
        result["errors"].append(repr(exc))

    _emit(result)
    return 0


if __name__ == "__main__":
    sys.exit(main())
