const path = require('node:path');
const fsSync = require('node:fs');
const os = require('node:os');
const { execFile, spawn } = require('node:child_process');
const { dialog } = require('electron');

/*
 * pytest backend.
 *
 * The single place that actually talks to pytest + Python environments. The main
 * process exposes these over IPC and the renderer reaches them only through the
 * PytestClient (pytest-client.js). Swapping in a real test runner later means
 * changing this module alone.
 */

// Sentinel that fences the collector's JSON inside its stdout.
const COLLECT_MARK = '@@G4_COLLECT_JSON@@';

// Sentinel that fences a run's per-test events inside its stdout.
const RUN_EVENT_MARK = '@@G4_EVT@@';

// Where a venv/conda prefix keeps its interpreter, per platform.
const INTERPRETER_RELATIVE_PATHS = process.platform === 'win32'
    ? ['Scripts/python.exe', 'Scripts/python3.exe', 'python.exe']
    : ['bin/python', 'bin/python3'];

// One probe script: prints Python version, pytest version (or null) and sys.executable.
const PYTHON_PROBE_SCRIPT = [
    'import sys,json',
    'try:',
    ' import pytest as _p; pv=_p.__version__',
    'except Exception:',
    ' pv=None',
    'print(json.dumps({"v":"%d.%d.%d"%sys.version_info[:3],"pytest":pv,"exe":sys.executable}))'
].join('\n');

// Ordering rank for the interpreter list (lower sorts first).
const SOURCE_RANK = { venv: 0, poetry: 1, pipenv: 2, conda: 3, system: 4, custom: 5 };

// Candidate child-directory names that commonly hold a project virtualenv.
const VENV_DIR_NAMES = ['.venv', 'venv', 'env', '.env', 'virtualenv', '.virtualenv'];

// Matches any whitespace; used to decide whether a command part needs quoting.
const WHITESPACE_PATTERN = /\s/;

// Matches a trailing carriage return; used to normalize CRLF stream lines to LF.
const TRAILING_CARRIAGE_RETURN_PATTERN = /\r$/;

// Live pytest run processes, keyed by runId, so a later stopRun call can signal them.
// Owned here (module-level) because the spawned child must remain reachable across the
// async stdout/stderr/close callbacks; each entry is removed on the run's error/close.
const runningProcesses = new Map();

/**
 * Opens a native picker for a custom interpreter and validates the choice.
 *
 * @param {Electron.BrowserWindow} browserWindow - The window to scope the dialog to.
 * @returns {Promise<object|null>} A validated interpreter entry, or null on cancel.
 */
async function browseInterpreter(browserWindow) {
    // Show the native file chooser scoped to the requesting window.
    const result = await dialog.showOpenDialog(browserWindow, {
        title: 'Select Python Interpreter',
        properties: ['openFile']
    });

    if (result.canceled || result.filePaths.length === 0) {
        return null;
    }

    // Probe the chosen executable and return it as a validated entry.
    const selectedPath = result.filePaths[0];
    const interpreterInformation = await getInterpreterInformation(selectedPath);

    return {
        path: selectedPath,
        name: path.basename(selectedPath),
        source: 'custom',
        distance: 0,
        version: interpreterInformation.version,
        pytest: interpreterInformation.pytest,
        broken: interpreterInformation.broken
    };
}

/**
 * Discovers, de-dupes, validates and orders all interpreters reachable from a folder.
 *
 * Behavior:
 * - Gathers venv (up-tree) + poetry + pipenv + conda envs, then the System interpreter.
 * - De-dupes by real path (nearest wins), validates each, and orders env-first.
 *
 * @param {string} folder - The tests folder to scan from.
 * @returns {Promise<{interpreters: Array<object>}>} The ordered interpreter list.
 */
async function findInterpreters(folder = '') {
    // Without a folder there is nothing to scan.
    if (!folder) {
        return { interpreters: [] };
    }

    // Gather every environment kind, then append the system interpreter.
    const environmentGroups = await Promise.all([
        Promise.resolve(findVirtualEnvironments(folder)),
        findPoetryEnvironment(folder),
        findPipenvEnvironment(folder),
        findCondaEnvironments()
    ]);
    const rawInterpreters = environmentGroups.flat();
    const systemEntry = await getSystemInterpreter();

    if (systemEntry) {
        rawInterpreters.push(systemEntry);
    }

    // Dedup by real path, keeping the nearest (lowest distance) duplicate.
    const interpretersByPath = new Map();

    for (const interpreter of rawInterpreters) {
        // Resolve symlinks so the same physical interpreter de-dupes regardless of path spelling.
        let key = interpreter.path;

        try {
            key = fsSync.realpathSync(interpreter.path);
        } catch {
            // Keep the raw path when it can't be resolved.
        }

        key = process.platform === 'win32' ? key.toLowerCase() : key;
        const previous = interpretersByPath.get(key);

        if (!previous || interpreter.distance < previous.distance) {
            interpretersByPath.set(key, interpreter);
        }
    }

    // Validate any entries not already probed (the system entry already was).
    const validatedInterpreters = await Promise.all([...interpretersByPath.values()].map(async (interpreter) => {
        if (interpreter.version !== undefined) {
            return interpreter;
        }

        const interpreterInformation = await getInterpreterInformation(interpreter.path);

        return {
            ...interpreter,
            version: interpreterInformation.version,
            pytest: interpreterInformation.pytest,
            broken: interpreterInformation.broken
        };
    }));

    // Order by source rank, then distance, then name.
    validatedInterpreters.sort((left, right) =>
        (SOURCE_RANK[left.source] - SOURCE_RANK[right.source])
        || (left.distance - right.distance)
        || left.name.localeCompare(right.name));

    return { interpreters: validatedInterpreters };
}

/**
 * Discovers tests via `pytest --collect-only` (bundled collector, in-memory).
 *
 * Behavior:
 * - Uses the chosen interpreter (pythonPath) or falls back to a PATH interpreter.
 * - Maps the expression to pytest's `-k`; logs the exact spawned command line.
 * - Reads the collector's fenced JSON from stdout (a non-zero exit is tolerated).
 *
 * @param {object} options - { folderPath, expression, pythonPath }.
 * @returns {Promise<object>} { folderPath, expression, tests, warnings, command } or { ..., error }.
 */
async function findTests({ folderPath, expression, pythonPath } = {}) {
    // Normalize inputs up front so every branch shares the same values.
    const folder = folderPath || '';
    const normalizedExpression = expression || '';

    // Builds a uniform failure result so every early exit returns the same shape.
    const newFailureResult = (errorMessage, commandLine = '') =>
        ({ folderPath: folder, expression: normalizedExpression, tests: [], error: errorMessage, command: commandLine });

    if (!folder) {
        return newFailureResult('No folder selected.');
    }

    // Use the explicitly chosen interpreter; otherwise fall back to PATH.
    let command;
    let prefixArguments;

    if (pythonPath) {
        command = pythonPath;
        prefixArguments = [];
    } else {
        const launcher = await findPython();

        if (!launcher) {
            return newFailureResult('Python 3 was not found. Install Python 3 with pytest, '
                + 'or set the G4_PYTHON environment variable to your interpreter.');
        }

        [command, prefixArguments] = launcher;
    }

    // Assemble the collector invocation (expression maps to pytest's -k).
    const script = getPythonScriptPath('collect_pytest.py');
    const argumentsList = [...prefixArguments, script, folder];

    if (normalizedExpression) {
        argumentsList.push(normalizedExpression);
    }

    // Log the exact spawned command for transparency/debugging.
    const commandLine = formatCommand([command, ...argumentsList]);
    console.log(`[pytest.findTests] ${commandLine}`);

    // A non-zero exit is normal when some files fail to import, so ignore the exit
    // code and read the fenced JSON from stdout regardless.
    const { error: collectionError, stdout, stderr } = await invokeProcess(command, argumentsList, {
        cwd: folder,
        timeout: 60000,
        maxBuffer: 1 << 24,
        env: { ...process.env, PYTHONDONTWRITEBYTECODE: '1' }
    });

    // The collector fences its JSON between two markers; without them there's no result.
    const fencedSections = stdout.split(COLLECT_MARK);

    if (fencedSections.length < 3) {
        // Surface the real reason so packaging/path/import problems aren't hidden. Prefer the
        // child's stderr (e.g. "can't open file ...", "No module named 'pytest'", a traceback's
        // last line); fall back to the spawn error message.
        const stderrText = stderr.trim();
        const lastStderrLine = stderrText ? stderrText.split('\n').filter((line) => line.trim()).pop() : '';
        const detailSource = lastStderrLine || collectionError?.message || '';
        const errorDetail = detailSource ? ` (${detailSource.trim().slice(0, 600)})` : '';

        return newFailureResult(`Test collection produced no output${errorDetail}. Is pytest installed?`, commandLine);
    }

    // Parse the fenced JSON payload.
    let parsed;

    try {
        parsed = JSON.parse(fencedSections[1]);
    } catch (parseError) {
        return newFailureResult(`Could not parse collection output: ${parseError.message}`, commandLine);
    }

    // A fatal flag (e.g. pytest missing) is surfaced as an error.
    if (parsed.fatal) {
        return newFailureResult(parsed.fatal, commandLine);
    }

    return {
        folderPath: folder,
        rootdir: parsed.rootdir || '',
        expression: normalizedExpression,
        tests: Array.isArray(parsed.tests) ? parsed.tests : [],
        warnings: Array.isArray(parsed.errors) ? parsed.errors : [],
        command: commandLine
    };
}

/**
 * Returns the logical CPU count (used to size the parallel-run worker pool).
 *
 * @returns {number} The number of logical CPUs.
 *
 * @remarks
 * Compute-only: reads the platform CPU count and owns no state.
 */
function getCpuCount() {
    return os.cpus().length;
}

/**
 * Runs the given tests with pytest, streaming per-test events as they happen.
 *
 * Behavior:
 * - Uses the chosen interpreter (pythonPath) or a PATH interpreter; spawns the
 *   bundled run_pytest.py with cwd=rootdir (pinned via --rootdir) and the rootdir-
 *   relative node ids to run. `parallel` adds `-n auto` when pytest-xdist is available.
 * - Streams events through `onEvent({ runId, type, ... })`: `start`/`result` from the
 *   fenced markers, and `log` for every other (raw) pytest output line + stderr.
 * - Writes a JUnit report (into reportsFolder when set, else a hidden ".reports"
 *   folder under the rootdir; the temp dir only as a last resort).
 * - Resolves when the process exits with a tally + the report path.
 *
 * @param {object} options - { rootdir, tests, pythonPath, parallel, reportsFolder, allure, allureFolder, runId }.
 * @param {(event: object) => void} [onEvent] - Receives streamed run events.
 * @returns {Promise<object>} { runId, tally, totalTime, failed, canceled, reportPath, error? }.
 *
 * @remarks
 * Uses explicit module-level state (runningProcesses) because the spawned child must
 * remain cancellable across async callbacks until the process closes.
 */
async function invokeTests({ rootdir, tests, pythonPath, parallel, reportsFolder, allure = true, allureFolder, runId } = {}, onEvent = () => { }) {
    // Run-scoped state and the result builder shared by every exit path.
    const rootDirectory = rootdir || '';
    const testIds = Array.isArray(tests) ? tests : [];
    const tally = { passed: 0, failed: 0, skipped: 0, error: 0 };
    let totalTime = 0;

    // Builds the final run result, stamping the live tally and a derived failure flag.
    const newRunResult = (extraFields) =>
        ({ runId, tally, totalTime, failed: (tally.failed + tally.error) > 0, ...extraFields });

    // Resolve the interpreter: explicit choice, else a PATH interpreter.
    let command;
    let prefixArguments;

    if (pythonPath) {
        command = pythonPath;
        prefixArguments = [];
    } else {
        const launcher = await findPython();

        if (!launcher) {
            return newRunResult({ canceled: false, error: 'Python 3 was not found.' });
        }

        [command, prefixArguments] = launcher;
    }

    // Resolve the reports directory, then create it up front because pytest won't
    // create missing parents; fall back to the temp dir only if it can't be made.
    let reportsDirectory = getReportsDirectory({ reportsFolder, rootDirectory });

    try {
        fsSync.mkdirSync(reportsDirectory, { recursive: true });
    } catch {
        reportsDirectory = os.tmpdir();
    }

    const timestamp = new Date().toISOString().replace(/[:.]/g, '-');
    const reportPath = path.join(reportsDirectory, `g4-run-${timestamp}.xml`);

    // Allure results directory (only when Collect is enabled and a target resolves).
    // An empty string disables the switch; the runner also skips it when allure-pytest
    // isn't installed.
    const allureDirectory = getAllureResultsDirectory({ allureEnabled: allure, allureFolder, rootDirectory });

    // Assemble the run command and log it. Node ids are relative to the rootdir,
    // which is also the working directory, so they resolve correctly.
    const script = getPythonScriptPath('run_pytest.py');
    const argumentsList = [...prefixArguments, script, rootDirectory, reportPath, parallel ? '1' : '0', allureDirectory, ...testIds];
    console.log(`[pytest.invokeTests] ${formatCommand([command, ...argumentsList])}`);

    // Spawn the run; stream stdout line-by-line, forwarding events + raw output.
    const child = spawn(command, argumentsList, {
        cwd: rootDirectory || undefined,
        env: { ...process.env, PYTHONDONTWRITEBYTECODE: '1', PYTHONUNBUFFERED: '1' }
    });

    // Track the child so stopRun can signal it while the run is in flight.
    runningProcesses.set(runId, child);

    // Stdout arrives in arbitrary chunks; buffer here and emit only whole lines.
    let buffer = '';

    // Parse one stdout line: a fenced event, or a raw output line.
    const onLine = (line) => {
        const markerStart = line.indexOf(RUN_EVENT_MARK);
        const markerEnd = line.lastIndexOf(RUN_EVENT_MARK);

        if (markerStart !== -1 && markerEnd > markerStart) {
            try {
                const event = JSON.parse(line.slice(markerStart + RUN_EVENT_MARK.length, markerEnd));

                // A result event updates the live tally and accumulates total run time.
                if (event.type === 'result') {
                    tally[event.outcome] = (tally[event.outcome] || 0) + 1;
                    totalTime += event.duration || 0;
                }

                onEvent({ runId, ...event });
            } catch {
                // Ignore a malformed event line.
            }

            return;
        }

        onEvent({ runId, type: 'log', text: line });
    };

    // Append a stdout chunk and drain every whole line it completes.
    const onStdoutData = (chunk) => {
        buffer += chunk.toString();
        let newlineIndex = buffer.indexOf('\n');

        while (newlineIndex >= 0) {
            onLine(buffer.slice(0, newlineIndex).replace(TRAILING_CARRIAGE_RETURN_PATTERN, ''));
            buffer = buffer.slice(newlineIndex + 1);
            newlineIndex = buffer.indexOf('\n');
        }
    };

    // Forward a single stderr line as a log event, skipping blank lines.
    const onStderrLine = (line) => {
        if (!line.trim()) {
            return;
        }

        onEvent({ runId, type: 'log', text: line.replace(TRAILING_CARRIAGE_RETURN_PATTERN, ''), stderr: true });
    };

    // Split a stderr chunk into lines and forward each one.
    const onStderrData = (chunk) => {
        chunk.toString().split('\n').forEach(onStderrLine);
    };

    child.stdout.on('data', onStdoutData);
    child.stderr.on('data', onStderrData);

    // Resolve when the process exits (flush any trailing partial line first).
    return new Promise((resolve) => {
        // A spawn/runtime failure ends the run; drop the handle and report the error.
        const onChildError = (error) => {
            runningProcesses.delete(runId);
            onEvent({ runId, type: 'log', text: `spawn error: ${error.message}`, stderr: true });
            resolve(newRunResult({ canceled: false, error: error.message }));
        };

        // Normal exit: flush the last partial line, then classify cancel vs. completion.
        const onChildClose = (exitCode, signal) => {
            if (buffer.trim()) {
                onLine(buffer.replace(TRAILING_CARRIAGE_RETURN_PATTERN, ''));
            }

            // A kill or terminating signal means the run was canceled rather than finished.
            const canceled = child.killed || signal !== null;
            runningProcesses.delete(runId);
            resolve(newRunResult({ canceled, reportPath }));
        };

        child.on('error', onChildError);
        child.on('close', onChildClose);
    });
}

/**
 * Stops a running pytest invocation by its run id.
 *
 * Behavior:
 * - Kills the tracked child process; with xdist, worker processes may linger.
 *
 * @param {number} runId - The run id passed to invokeTests.
 * @returns {boolean} True when a process was found and signalled.
 *
 * @remarks
 * Uses explicit module-level state (runningProcesses) to locate the live child by id.
 */
function stopRun(runId) {
    const child = runningProcesses.get(runId);

    if (!child) {
        return false;
    }

    child.kill();

    return true;
}

/**
 * Finds conda environments (global, via CONDA_PREFIX and the conda CLI).
 *
 * Behavior:
 * - Includes the active CONDA_PREFIX when set.
 * - Adds every prefix reported by `conda env list --json`; failures are ignored.
 *
 * @returns {Promise<Array<object>>} The discovered conda interpreter entries.
 */
async function findCondaEnvironments() {
    // Collected conda interpreter entries.
    const found = [];

    // Add a conda prefix's interpreter when it resolves.
    const addPrefix = (prefix, name) => {
        const interpreterPath = getInterpreterFromPrefix(prefix);

        if (interpreterPath) {
            found.push({
                path: interpreterPath,
                name: name || path.basename(prefix),
                source: 'conda',
                distance: 99
            });
        }
    };

    // Include the currently-active conda environment, if any.
    if (process.env.CONDA_PREFIX) {
        addPrefix(process.env.CONDA_PREFIX);
    }

    // Query the conda CLI for all environments (defensively - it may be absent).
    const { error, stdout } = await invokeProcess('conda', ['env', 'list', '--json'], { timeout: 8000 });

    if (!error) {
        try {
            // `envs` is the conda CLI's JSON field listing every environment prefix.
            const environments = JSON.parse(stdout).envs || [];
            environments.forEach((prefix) => addPrefix(prefix));
        } catch {
            // Ignore unparseable conda output.
        }
    }

    return found;
}

/**
 * Finds the pipenv-managed virtualenv for a folder (resolved via the pipenv CLI).
 *
 * Behavior:
 * - Runs `pipenv --venv` in the folder; returns [] on any failure.
 *
 * @param {string} folder - The project folder.
 * @returns {Promise<Array<object>>} A single-entry array, or [].
 */
async function findPipenvEnvironment(folder) {
    // Ask pipenv for the environment path; ignore the host's active venv.
    const { error, stdout } = await invokeProcess('pipenv', ['--venv'],
        { cwd: folder, timeout: 8000, env: { ...process.env, PIPENV_IGNORE_VIRTUALENVS: '1' } });

    if (error) {
        return [];
    }

    // Resolve the interpreter inside the reported prefix.
    const prefix = stdout.trim();
    const interpreterPath = prefix && getInterpreterFromPrefix(prefix);

    return interpreterPath
        ? [{ path: interpreterPath, name: path.basename(prefix), source: 'pipenv', distance: 51 }]
        : [];
}

/**
 * Finds the poetry-managed virtualenv for a folder (resolved via the poetry CLI).
 *
 * Behavior:
 * - Runs `poetry env info -p` in the folder; returns [] on any failure.
 *
 * @param {string} folder - The project folder.
 * @returns {Promise<Array<object>>} A single-entry array, or [].
 */
async function findPoetryEnvironment(folder) {
    // Ask poetry for the active environment path; bail quietly when unavailable.
    const { error, stdout } = await invokeProcess('poetry', ['env', 'info', '-p'], { cwd: folder, timeout: 8000 });

    if (error) {
        return [];
    }

    // Resolve the interpreter inside the reported prefix.
    const prefix = stdout.trim();
    const interpreterPath = prefix && getInterpreterFromPrefix(prefix);

    return interpreterPath
        ? [{ path: interpreterPath, name: path.basename(prefix), source: 'poetry', distance: 50 }]
        : [];
}

/**
 * Resolves a usable PATH Python interpreter, honoring the G4_PYTHON override.
 *
 * Behavior:
 * - Tries G4_PYTHON when set; otherwise platform-appropriate candidates.
 * - Returns the first runnable candidate as [command, prefixArguments], or null.
 * - Resolves on demand (no caching) so it never holds hidden module state.
 *
 * @returns {Promise<[string, string[]]|null>} The launcher pair, or null when none run.
 */
async function findPython() {
    // Prefer an explicit override; otherwise the usual per-platform launchers.
    const override = process.env.G4_PYTHON;

    // Candidate launchers to test, in order of preference. Each is [command, prefixArguments].
    let candidates;

    // On Windows, the "py" launcher is preferred for its Python version selection (e.g. "py -3").
    // On Linux, "python3" is preferred to avoid accidentally hitting Python 2.
    if (override) {
        candidates = [[override, []]];
    } else {
        candidates = process.platform === 'win32'
            ? [['py', ['-3']], ['python', []], ['python3', []]]
            : [['python3', []], ['python', []]];
    }

    // Return the first candidate that actually runs.
    for (const [command, prefixArguments] of candidates) {
        // eslint-disable-next-line no-await-in-loop
        if (await testPythonCommand(command, prefixArguments)) {
            return [command, prefixArguments];
        }
    }

    // No candidates ran successfully, so there is no system interpreter available.
    return null;
}

/**
 * Finds virtualenvs by walking the folder's ancestors (in-tree environments).
 *
 * Behavior:
 * - At each ancestor, checks the directory itself and the common venv child names.
 * - Records each as { path, name, source:'venv', distance } where distance is the
 *   number of ancestor steps (0 = inside the chosen folder).
 * - Stops at the filesystem root or after 12 levels.
 *
 * @param {string} folder - The starting folder.
 * @returns {Array<object>} The discovered venv interpreter entries.
 */
function findVirtualEnvironments(folder) {
    // Accumulated entries and the current ancestor + its distance from the folder.
    const found = [];
    let directory = path.resolve(folder);
    let distance = 0;

    // Record a resolvable interpreter under `prefix` labeled with `baseName`. Reads the current
    // `distance` on each call, so it stays correct as the walk climbs to parent directories.
    const addEnvironment = (prefix, baseName) => {
        const interpreterPath = getInterpreterFromPrefix(prefix);

        if (interpreterPath) {
            found.push({
                path: interpreterPath,
                name: baseName + (distance > 0 ? ' (parent)' : ''),
                source: 'venv',
                distance
            });
        }
    };

    for (; ;) {
        // The ancestor itself may be a venv root.
        if (testVirtualEnvironment(directory)) {
            addEnvironment(directory, path.basename(directory));
        }

        // Each common child name may hold a project venv.
        for (const name of VENV_DIR_NAMES) {
            const childPath = path.join(directory, name);

            if (testVirtualEnvironment(childPath) || getInterpreterFromPrefix(childPath)) {
                addEnvironment(childPath, name);
            }
        }

        // Stop at the filesystem root or once the search depth cap is reached.
        const parent = path.dirname(directory);

        if (parent === directory || distance >= 12) {
            break;
        }

        directory = parent;
        distance += 1;
    }

    return found;
}

/**
 * Renders an argv array as a single copy-pasteable command line.
 *
 * Behavior:
 * - Double-quotes any part containing whitespace; joins with spaces.
 *
 * @param {string[]} commandParts - The command followed by its arguments.
 * @returns {string} The formatted command line.
 *
 * @remarks
 * Compute-only: formats the provided parts without touching state.
 */
function formatCommand(commandParts) {
    // Quote parts with spaces so the line round-trips when pasted.
    return commandParts.map((part) => (WHITESPACE_PATTERN.test(part) ? `"${part}"` : part)).join(' ');
}

/**
 * Resolves the Allure results directory for a pytest run.
 *
 * Behavior:
 * - Returns an empty string (which disables the switch) when Allure is off or no
 *   target can be resolved; otherwise the chosen folder or a hidden ".allure-results".
 *
 * @param {object} options - Directory resolution options.
 * @param {boolean} options.allureEnabled - Whether Allure collection is enabled.
 * @param {string} options.allureFolder - The user-selected Allure results folder, if any.
 * @param {string} options.rootDirectory - The pytest root directory, if any.
 * @returns {string} The Allure results directory, or an empty string when disabled.
 *
 * @remarks
 * Compute-only: derives the directory from explicit inputs without reading or mutating state.
 */
function getAllureResultsDirectory(options) {
    const { allureEnabled, allureFolder, rootDirectory } = options;

    if (!allureEnabled) {
        return '';
    }

    if (allureFolder) {
        return allureFolder;
    }

    if (!rootDirectory) {
        return '';
    }

    return path.join(rootDirectory, '.allure-results');
}

/**
 * Resolves the interpreter executable inside a venv/conda prefix.
 *
 * Behavior:
 * - Returns the first existing per-platform candidate path under the prefix.
 * - Returns null when none of the candidates exist.
 *
 * @param {string} prefix - The environment prefix directory.
 * @returns {string|null} The interpreter path, or null.
 */
function getInterpreterFromPrefix(prefix) {
    // Return the first interpreter path that exists under the prefix.
    for (const relativePath of INTERPRETER_RELATIVE_PATHS) {
        const candidate = path.join(prefix, ...relativePath.split('/'));

        if (fsSync.existsSync(candidate)) {
            return candidate;
        }
    }

    return null;
}

/**
 * Probes an interpreter for its version, pytest version and real executable.
 *
 * Behavior:
 * - Runs the probe script and parses the final stdout line as JSON.
 * - Returns a `broken` result when the process fails or output can't be parsed.
 *
 * @param {string} command - The interpreter command/path.
 * @param {string[]} [prefixArguments] - Leading args (e.g. ["-3"]).
 * @returns {Promise<{version: (string|null), pytest: (string|null), executable: (string|null), broken?: boolean}>}
 */
async function getInterpreterInformation(command, prefixArguments = []) {
    // Run the probe; a process error means the interpreter is not usable.
    const { error, stdout } = await invokeProcess(command, [...prefixArguments, '-c', PYTHON_PROBE_SCRIPT], { timeout: 8000 });

    if (error) {
        return { version: null, pytest: null, executable: null, broken: true };
    }

    // Parse the final stdout line as the probe's JSON payload. The probe emits compact
    // keys (`v`, `pytest`, `exe`) that this function maps to readable result fields.
    try {
        const line = stdout.trim().split('\n').pop();
        const parsed = JSON.parse(line);

        return { version: parsed.v, pytest: parsed.pytest, executable: parsed.exe };
    } catch {
        return { version: null, pytest: null, executable: null, broken: true };
    }
}

/**
 * Resolves a bundled Python helper script to a real on-disk path.
 *
 * Behavior:
 * - In a packaged app the scripts live inside app.asar, which the spawned (external)
 *   Python process cannot read; the build's `asarUnpack` rule copies them to
 *   app.asar.unpacked, so this redirects the path there. A no-op in development.
 *
 * @param {string} scriptName - The helper file name (e.g. "collect_pytest.py").
 * @returns {string} The on-disk path the Python interpreter can open.
 *
 * @remarks
 * Compute-only: derives a path from __dirname and the name without touching state.
 */
function getPythonScriptPath(scriptName) {
    const bundledPath = path.join(__dirname, '..', 'py', scriptName);

    return bundledPath.replace(`app.asar${path.sep}`, `app.asar.unpacked${path.sep}`);
}

/**
 * Resolves the JUnit reports directory for a pytest run.
 *
 * Behavior:
 * - Prefers the user-selected folder, then a hidden ".reports" folder under the rootdir,
 *   and finally the temp dir when there is no rootdir.
 *
 * @param {object} options - Directory resolution options.
 * @param {string} options.reportsFolder - The user-selected reports folder, if any.
 * @param {string} options.rootDirectory - The pytest root directory, if any.
 * @returns {string} The chosen reports directory.
 *
 * @remarks
 * Compute-only: selects a path from explicit inputs without creating it or touching state.
 */
function getReportsDirectory(options) {
    const { reportsFolder, rootDirectory } = options;

    if (reportsFolder) {
        return reportsFolder;
    }

    if (rootDirectory) {
        return path.join(rootDirectory, '.reports');
    }

    return os.tmpdir();
}

/**
 * Resolves the PATH/system interpreter as a validated entry.
 *
 * Behavior:
 * - Locates a runnable launcher via findPython, then probes it.
 * - Returns null when no interpreter is found or it has no real executable.
 *
 * @returns {Promise<object|null>} The "System Python" entry, or null.
 */
async function getSystemInterpreter() {
    // Find a runnable launcher; without one there is no system interpreter.
    const launcher = await findPython();

    if (!launcher) {
        return null;
    }

    // Probe it for version/pytest and resolve its real executable path.
    const [command, prefixArguments] = launcher;
    const interpreterInformation = await getInterpreterInformation(command, prefixArguments);

    if (!interpreterInformation.executable) {
        return null;
    }

    return {
        path: interpreterInformation.executable,
        name: 'System Python',
        source: 'system',
        distance: 100,
        version: interpreterInformation.version,
        pytest: interpreterInformation.pytest
    };
}

/**
 * Runs a child process and resolves with its error, stdout and stderr (never rejects).
 *
 * Behavior:
 * - Wraps Node's execFile in a Promise that always resolves.
 * - Defaults maxBuffer to 4 MiB; callers may override via options.
 * - A non-zero exit / spawn failure surfaces as `error` rather than a throw, so
 *   callers can inspect partial stdout/stderr regardless.
 *
 * @param {string} command - The executable to run.
 * @param {string[]} argumentsList - The argument list.
 * @param {object} [options] - execFile options (cwd, timeout, env, maxBuffer, ...).
 * @returns {Promise<{error: (Error|null), stdout: string, stderr: string}>} The result bundle.
 *
 * @remarks
 * Compute-only: derives a result bundle from its inputs and owns no module-level state.
 */
function invokeProcess(command, argumentsList, options = {}) {
    // Resolve (never reject) so callers can read stdout/stderr even on a non-zero exit.
    return new Promise((resolve) => {
        execFile(command, argumentsList, { maxBuffer: 1 << 22, ...options }, (error, stdout, stderr) =>
            resolve({ error, stdout: stdout || '', stderr: stderr || '' }));
    });
}

/**
 * Tests whether a Python launcher candidate runs successfully.
 *
 * Behavior:
 * - Invokes `<command> <prefixArguments...> --version` with a short timeout.
 * - Resolves true only when the process exits without error.
 *
 * @param {string} command - The launcher command (e.g. "py", "python3").
 * @param {string[]} prefixArguments - Leading args (e.g. ["-3"] for the Windows launcher).
 * @returns {Promise<boolean>} True when the candidate is runnable.
 */
async function testPythonCommand(command, prefixArguments) {
    // The candidate is usable when `--version` runs without error.
    const { error } = await invokeProcess(command, [...prefixArguments, '--version'], { timeout: 5000 });

    return !error;
}

/**
 * Tests whether a directory is a virtualenv root.
 *
 * Behavior:
 * - Treats the presence of a `pyvenv.cfg` file as the marker.
 *
 * @param {string} directory - The directory to test.
 * @returns {boolean} True when the directory is a venv root.
 */
function testVirtualEnvironment(directory) {
    // A venv root is identified by its pyvenv.cfg marker file.
    return fsSync.existsSync(path.join(directory, 'pyvenv.cfg'));
}

module.exports = {
    browseInterpreter,
    findInterpreters,
    findTests,
    getCpuCount,
    invokeTests,
    stopRun
};
