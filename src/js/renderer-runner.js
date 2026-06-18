'use strict';

/*
 * Renderer run actions: folder select, discovery, and the streaming pytest invocation.
 */

/**
 * Classifies a raw pytest output line into a console line kind for coloring.
 *
 * @param {string} text - The output line.
 * @param {boolean} [stderr] - Whether the line came from stderr.
 * @returns {string} A console kind: fail|pass|warn|muted.
 */
function getLineKind(text, stderr) {
    if (stderr) {
        return 'warn';
    }

    if (/\bFAILED\b|\bERROR\b|^E\s|FAILURES/.test(text)) {
        return 'fail';
    }

    if (/\bPASSED\b|\bpassed\b/.test(text)) {
        return 'pass';
    }

    if (/\bSKIPPED\b|\bskipped\b|\bwarning/i.test(text)) {
        return 'warn';
    }

    return 'muted';
}

/**
 * Maps a pytest outcome to a plan-row status (error renders as failed).
 *
 * @param {string} outcome - pytest outcome (passed|failed|skipped|error).
 * @returns {string} The row status.
 */
function getRowStatus(outcome) {
    if (outcome === 'passed' || outcome === 'failed' || outcome === 'skipped') {
        return outcome;
    }

        // Treat errors and any unexpected outcome as a failed badge.
        return 'failed';
}

/**
 * Runs a set of plan items with real pytest, updating rows live from streamed events.
 *
 * Behavior:
 * - Maps each node id to the plan rows referencing it (duplicates share a verdict);
 *   runs the unique ids. Rows go queued to running on start, then to outcome on result.
 * - Raw pytest output streams into the console; on cancel, unfinished rows reset to not-run.
 * - Refreshes the Reports list when a JUnit report lands under the selected reports folder.
 *
 * @param {Array<object>} items - The run items [{ uid, testId }].
 * @param {object} [options] - Run options.
 * @param {boolean} [options.scheduled] - Whether this run came from a schedule.
 * @param {string} [options.label] - The schedule label, for logging.
 * @param {boolean} [options.parallel] - Whether to request xdist (-n auto).
 * @returns {Promise<boolean>} True when any test failed.
 */
async function invokePlanRun(items, { scheduled = false, label = '', parallel = false } = {}) {
    let labelText = '';

    if (label) {
        labelText = `: ${label}`;
    }

    let tag = '';

    if (scheduled) {
        tag = ` (scheduled${labelText})`;
    }

    const runId = runtime.nextUid++;

    // Map each node id to the plan rows (uids) that reference it (handles duplicates).
    const uidsByTestId = new Map();
    items.forEach((item) => {
        let list = uidsByTestId.get(item.testId);

        if (!list) {
            list = [];
        }

        list.push(item.uid);
        uidsByTestId.set(item.testId, list);
    });

    const uniqueIds = [...uidsByTestId.keys()];

    const applyToRows = (testId, status) => {
        let rowUids = uidsByTestId.get(testId);

        if (!rowUids) {
            rowUids = [];
        }

        rowUids.forEach((uid) => setPlanStatus(uid, status));
    };

    // Reset to queued and register the run so Stop can cancel it.
    items.forEach((item) => setPlanStatus(item.uid, 'queued'));
    runtime.activeRunIds.add(runId);
    showApp();
    showButtons();

    writeLog(`Starting pytest run${tag}...`, 'info');

    const summary = await testClient.invokeTests(
        {
            rootdir: state.rootdir || state.folderPath,
            tests: uniqueIds,
            interpreter: state.interpreter,
            parallel,
            reportsFolder: state.reportsFolderPath,
            allure: state.allureEnabled,
            allureFolder: state.allureFolderPath,
            runId
        },
        {
            onStart: (testId) => {
                applyToRows(testId, 'running');
                const firstUid = (uidsByTestId.get(testId) || [])[0];

                if (firstUid !== undefined) {
                    showPlanRowInView(firstUid);
                }

                showApp();
            },
            onTest: (result) => {
                applyToRows(result.id, getRowStatus(result.outcome));
                showApp();
            },
            onLog: (text, stderr) => {
                if (text) {
                    writeLog(text, getLineKind(text, stderr));
                }
            }
        }
    );

    runtime.activeRunIds.delete(runId);

    // On cancel, leave finished rows alone but reset anything still queued/running.
    if (summary.canceled) {
        items.forEach((item) => {
            const row = state.plan.find((candidate) => candidate.uid === item.uid);

            if (row && (row.status === 'queued' || row.status === 'running')) {
                setPlanStatus(item.uid, 'not-run');
            }
        });
        writeLog('Run canceled.', 'warn');
    }

    showButtons();
    showApp();

    // Surface the run's report. A manual, completed run points the Reports browser
    // at the folder the report was written to (so its source is always visible) and
    // opens the section; scheduled runs only refresh a list that already matches.
    if (summary.reportPath && !summary.canceled && !scheduled) {
        state.reportsFolderPath = getDirectoryName(summary.reportPath);
        await updateReports();          // re-scans + re-renders the folder header
        openReportsSection();
        requestSave();                  // persist the now-known folder
    } else if (state.reportsFolderPath && summary.reportPath

        && summary.reportPath.startsWith(state.reportsFolderPath)) {
        await updateReports();
    }

    return summary.failed;
}

/**
 * Prompts for a tests folder, then resolves its interpreters.
 *
 * @returns {Promise<void>}
 */
async function selectFolder() {
    const folder = await globalThis.g4.selectTestsFolder();

    if (!folder) {
        return;
    }

    state.folderPath = folder;
    writeLog(`Folder selected: ${folder}`, 'info');
    showApp();
    await updateInterpreters();   // resolve interpreters for the new folder
    const interpreter = state.interpreter;

    if (interpreter) {
        writeLog(`Interpreter: ${interpreter.name} (${interpreter.path}) - ${getInterpreterStatusText(interpreter)}`,
            interpreter.pytest ? 'info' : 'warn');
    } else {
        writeLog('No Python interpreter found for this folder - choose one via Browse...', 'warn');
    }
}

/**
 * Runs pytest discovery for the current folder/expression/interpreter.
 *
 * Behavior:
 * - Maps the expression to pytest's -k; logs the command and any import warnings.
 * - Leaves the plan untouched; resets only the tree-side filters.
 *
 * @returns {Promise<void>}
 */
async function startDiscovery() {
    if (!state.folderPath) {
        return;
    }

    state.expression = elements['input-expression'].value.trim();
    setStatus('discovering');
    showButtons();

    const logStateExpression = state.expression ? `-k ${state.expression}` : '(all tests)';
    writeLog('Discovering tests...', 'info');
    writeLog(`Query: ${logStateExpression}`);

    const result = await testClient.findTests({
        folder: state.folderPath,
        expression: state.expression,
        interpreter: state.interpreter
    });

    if (result.command) {
        writeLog(`$ ${result.command}`, 'muted');
    }

    // The plan is independent of discovery - leave it untouched. Only reset the
    // tree-side filters for the fresh result.
    state.selectedMarks.clear();
    state.collapsedNodes.clear();
    state.filterText = '';
    elements['input-filter'].value = '';

    if (result.error) {
        state.tests = [];
        writeLog(`Discovery failed: ${result.error}`, 'fail');
        setStatus('failed');
        showApp();
        return;
    }

    state.tests = result.tests || [];
    // Remember pytest's rootdir so runs execute from the same anchor (node ids are
    // relative to it). Fall back to the selected folder when none was reported.
    state.rootdir = result.rootdir || state.folderPath;
    // Surface per-file collection problems (import errors, etc.) without failing.
    const warnings = result.warnings || [];

    if (warnings.length) {
        writeLog(`${warnings.length} file(s) failed to import during collection:`, 'warn');
        warnings.forEach((warning) => writeLog(`  ${String(warning).split('\n')[0]}`, 'warn'));
    }

    writeLog(`collected ${state.tests.length} items`, 'muted');
    writeLog(`${state.tests.length} tests discovered.`, 'info');

    setStatus('ready');
    showApp();
}
