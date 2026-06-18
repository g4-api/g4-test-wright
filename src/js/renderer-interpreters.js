'use strict';

/*
 * Renderer interpreter integration: discovery + selection policy + state. The dropdown
 * UI lives in the interpreter-picker component; this module feeds it data via
 * showInterpreter() and reacts to its onSelect/onBrowse callbacks.
 */

/**
 * Opens the native picker for a custom interpreter, then adds + selects it.
 *
 * Behavior:
 * - Closes the dropdown, prompts for an executable, validates it via the main process.
 * - Prepends the result to the list (de-duped) and selects it; no-op on cancel.
 *
 * @returns {Promise<void>}
 */
async function addCustomInterpreter() {
    interpreterPicker.close();
    let entry;

    try {
        entry = await testClient.addCustomInterpreter();
    } catch (error) {
        writeLog(`Could not open interpreter: ${error.message}`, 'fail');
        return;
    }

    if (!entry) {
        return;
    }

    // Add (or move to front) and select it.
    state.interpreters = [entry, ...state.interpreters.filter((candidate) => candidate.path !== entry.path)];
    selectInterpreter(entry);
}

/**
 * Returns a short, human status for an interpreter (used in console log messages).
 *
 * @param {object} interpreter - The interpreter entry.
 * @returns {string} e.g. "Python 3.12 - pytest 9.0.3", "no pytest", or "not runnable".
 */
function getInterpreterStatusText(interpreter) {
    if (!interpreter) {
        return '';
    }

    const isBroken = interpreter.broken;
    const isVersionMissing = !interpreter.version;

    if (isBroken || isVersionMissing) {
        return 'not runnable';
    }

    let pytestText = 'no pytest';

    if (interpreter.pytest) {
        pytestText = `pytest ${interpreter.pytest}`;
    }

    return `Python ${interpreter.version} - ${pytestText}`;
}

/**
 * Chooses the default interpreter from a discovered list.
 *
 * Behavior:
 * - Always prefers an env (venv/conda/poetry/pipenv) over System: the nearest env
 *   with pytest, else the nearest env.
 * - A prior explicit *env* choice (preferPath) is kept; a saved System choice yields
 *   to a newly-present env. `list` arrives pre-sorted env-first from the main process.
 *
 * @param {Array<object>} list - The discovered interpreters.
 * @param {string} [preferPath] - A previously-chosen interpreter path to honor.
 * @returns {object|null} The interpreter to select, or null when the list is empty.
 */
function getPreferredInterpreter(list, preferPath) {
    if (list.length === 0) {
        return null;
    }

    const isEnv = (candidate) => candidate.source !== 'system' && candidate.source !== 'custom';

    // Keep an explicit prior non-System choice when it's still available.
    if (preferPath) {
        const saved = list.find((candidate) => candidate.path === preferPath);

        if (saved && saved.source !== 'system') {
            return saved;
        }
    }

    // Prefer envs: the nearest with pytest, else the nearest env.
    const envs = list.filter(isEnv);

    if (envs.length) {
        return envs.find((candidate) => candidate.pytest && !candidate.broken) || envs[0];
    }

    // No env: keep the saved entry if present, else the first (System).
    if (preferPath) {
        const saved = list.find((candidate) => candidate.path === preferPath);

        if (saved) {
            return saved;
        }
    }

    return list[0];
}

/**
 * Selects an interpreter and refreshes the picker + buttons.
 *
 * @param {object} interpreter - The interpreter to select.
 * @returns {void}
 */
function selectInterpreter(interpreter) {
    state.interpreter = interpreter;
    interpreterPicker.close();
    showInterpreter();
    showButtons();
    requestSave();
}

/**
 * Feeds the interpreter-picker component the current list, selection, and status.
 *
 * @returns {void}
 */
function showInterpreter() {
    if (!interpreterPicker) {
        return;
    }

    let placeholder = 'Select a folder first';

    if (state.folderPath) {
        placeholder = 'No interpreter found - Browse...';
    }

    const isEnabled = !!state.folderPath && !state.interpreterScanning;

    interpreterPicker.refresh({
        items: state.interpreters,
        selected: state.interpreter,
        busy: state.interpreterScanning,
        enabled: isEnabled,
        placeholder
    });
}

/**
 * Scans the chosen folder for interpreters and selects the default.
 *
 * Behavior:
 * - Clears the list when no folder is selected.
 * - Shows a scanning state, queries the main process, then picks the default
 *   (honoring `preferPath`).
 *
 * @param {string} [preferPath] - A saved interpreter path to re-select.
 * @returns {Promise<void>}
 */
async function updateInterpreters(preferPath) {
    // Clear the list when no folder is selected.
    if (!state.folderPath) {
        state.interpreters = [];
        state.interpreter = null;
        showInterpreter();
        showButtons();
        return;
    }

    // Set the busy state while we query the main process. The list will arrive pre-sorted env-first.
    state.interpreterScanning = true;
    
    // Show the busy state while we query the main process. The list will arrive pre-sorted env-first.
    showInterpreter();
    showButtons();

    // Query the main process, then pick the default (honoring `preferPath`).
    let list = [];

    try {
        const result = await testClient.findInterpreters({ folder: state.folderPath });

        if (Array.isArray(result?.interpreters)) {
            list = result.interpreters;
        }
    } catch (error) {
        writeLog(`Interpreter scan failed: ${error.message}`, 'fail');
    }

    // Update the list, selection, and busy state.
    state.interpreters = list;
    state.interpreter = getPreferredInterpreter(list, preferPath);
    state.interpreterScanning = false;
    
    // Refresh the picker and buttons to show the new list + selection + status.
    showInterpreter();
    showButtons();
}
