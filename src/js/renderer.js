'use strict';

/* Single source of truth */
const state = {
    folderPath: '',
    rootdir: '',                     // pytest rootdir from the last discovery (runs execute from here)
    expression: '',
    interpreters: [],                // discovered [{ path, name, source, version, pytest, distance }]
    interpreter: null,               // chosen interpreter object (drives discovery)
    interpreterScanning: false,      // interpreter scan in progress
    interpreterPanelOpen: false,     // interpreter dropdown visibility
    tests: [],                       // [{ id, name, file, line, marks, status }]
    plan: [],                        // ordered [{ uid, testId, status, checked }]
    selectedMarks: new Set(),        // active mark filters
    filterText: '',
    status: 'idle',                  // idle|discovering|ready|running|scheduled|failed
    scheduledRuns: [],               // up to 5: [{ id, runAt, label, plan, testParallel, timerId }]
    parallelMode: false,             // SCHEDULE: due runs start in parallel (true) or queue (false)
    planParallel: false,             // PLAN: tests within a run execute in parallel (true) or sequentially
    collapsedNodes: new Set(),       // groups that are collapsed
    consoleOpen: false,              // bottom drawer visibility
    consoleUnread: false,            // new output logged while collapsed
    showSidebar: true,               // left sidebar visible
    showRepo: true,                  // right repository column visible
    markPanelOpen: false,            // mark-filter dropdown visibility
    markSearch: '',                  // search text inside the mark dropdown
    repoFolderPath: '',              // folder scanned for saved plan files
    repoPlans: [],                   // [{ path, relativePath, fileName, itemCount, ... }]
    appendMode: false,               // drop loads append (true) or replace (false)
    reportsFolderPath: '',           // folder scanned for JUnit report files
    reportsList: [],                 // [{ path, relativePath, fileName, modifiedAt, tests, failures, ... }]
    reportsAppendMode: false,        // report drop appends (true) or replaces (false) the plan
    reportDateFilter: '',            // reports filter threshold (session-only, never persisted)
    allureFolderPath: '',            // folder browsed for Allure results (.allure-results)
    allureEnabled: true,             // when on, runs pass --alluredir; off skips it
    allureOpenInBrowser: false,      // Open target: external browser (true) or in-app window (false)
    collapsedSections: new Set(['allure']),  // accordion sections collapsed (by id: plans|reports|allure)
    accordionSizes: { plans: 1, reports: 1, allure: 1 }  // open-section height weights
};

/* Element lookup */
const elements = {};

/*  Threaded context 
 * The single explicit state container passed to every function as `context`.
 * `runtime` holds the former mutable module-level vars so nothing is hidden
 * module state. During this transition these are module-level; the final phase
 * moves their creation into initializeApp() and removes the module bindings. */
const runtime = {
    nextUid: 1,            // monotonic id for plan rows + schedules
    dragPayload: null,     // transient drag payload { kind, ids?, uid?, path?, plan? }
    cpuCount: 4,           // logical CPU count (from the main process)
    activeRuns: 0,         // in-flight run count
    activeRunIds: new Set(), // run ids of live pytest processes (for Stop)
    runFailed: false,      // any failure across the active run batch
    scheduledQueue: [],    // queued runs awaiting a free slot
    uiSidebarW: 290,       // sidebar width (px)
    uiRepoW: 320,          // repo column width (px)
    uiSplitTreeW: 0,       // Tree|Plan split (0 = default 1fr split)
    consoleHeightPx: 220,  // console drawer height (px)
    ready: false,          // gate autosave until the initial restore finishes
    saveTimer: null        // debounce handle for autosave
};

const context = {
    state,
    elements,
    runtime
};

const UNMARKED = 'unmarked';

// Flat folder glyph for the empty state; fill inherits the themed icon color.
const FOLDER_ICON =
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 640 640" width="28" height="28" ' +
    'fill="currentColor" aria-hidden="true">' +
    '<path d="M128 512L512 512C547.3 512 576 483.3 576 448L576 208C576 172.7 547.3 144 512 ' +
    '144L362.7 144C355.8 144 349 141.8 343.5 137.6L305.1 108.8C294 100.5 280.5 96 266.7 ' +
    '96L128 96C92.7 96 64 124.7 64 160L64 448C64 483.3 92.7 512 128 512z"/></svg>';

// Flat search glyph for the "no tests discovered" empty state.
const SEARCH_ICON =
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 640 640" width="28" height="28" ' +
    'fill="currentColor" aria-hidden="true">' +
    '<path d="M480 272C480 317.9 465.1 360.3 440 394.7L566.6 521.4C579.1 533.9 579.1 554.2 ' +
    '566.6 566.7C554.1 579.2 533.8 579.2 521.3 566.7L394.7 440C360.3 465.1 317.9 480 272 ' +
    '480C157.1 480 64 386.9 64 272C64 157.1 157.1 64 272 64C386.9 64 480 157.1 480 272zM272 ' +
    '416C351.5 416 416 351.5 416 272C416 192.5 351.5 128 272 128C192.5 128 128 192.5 128 ' +
    '272C128 351.5 192.5 416 272 416z"/></svg>';

const STATUS_LABEL = {
    idle: 'Idle',
    discovering: 'Discovering',
    ready: 'Ready',
    running: 'Running',
    scheduled: 'Scheduled',
    failed: 'Failed'
};

/**
 * Finds a discovered test by its id.
 *
 * Behavior:
 * - Returns the matching test object, or undefined when none matches.
 *
 * @param {string} id - The test id (nodeid) to look up.
 * @returns {object|undefined} The test, or undefined.
 */
function findTest(id) {
    return state.tests.find((test) => test.id === id);
}

/**
 * Populates the `elements` cache with every element looked up by id.
 *
 * Behavior:
 * - Resolves each known id via document.getElementById into the `elements` map.
 *
 * @returns {void}
 */
function getElements() {
    const ids = [
        "header-folder-path",
        "status-pill",
        "status-text",
        "sidebar",
        "btn-select-folder",
        "resizer-left",
        "interp-trigger",
        "interp-trigger-label",
        "interp-panel",
        "interp-options",
        "interp-browse",
        "input-expression",
        "btn-discover",
        "input-filter",
        "mark-trigger",
        "mark-trigger-label",
        "mark-panel",
        "mark-search",
        "mark-options",
        "mark-select-all",
        "mark-clear",
        "input-schedule",
        "btn-schedule",
        "schedule-list",
        "btn-parallel-toggle",
        "count-total",
        "count-visible",
        "count-plan",
        "count-checked",
        "btn-run",
        "btn-stop",
        "btn-clear-plan",
        "btn-import-plan",
        "btn-export-plan",
        "btn-save-plan-repo",
        "btn-parallel-plan",
        "btn-clear-tree",
        "tree-list",
        "plan-list",
        "pane-resizer",
        "resizer-right",
        "repo",
        "btn-select-plans-folder",
        "repo-folder",
        "btn-refresh-plans",
        "btn-append-toggle",
        "repo-list",
        "acc-plans",
        "acc-reports",
        "acc-allure",
        "acc-resizer-1",
        "acc-resizer-2",
        "btn-select-reports-folder",
        "reports-folder",
        "btn-refresh-reports",
        "btn-reports-append-toggle",
        "report-date-filter",
        "reports-list",
        "btn-select-allure-folder",
        "allure-folder",
        "btn-allure-toggle",
        "btn-allure-browser-toggle",
        "btn-open-allure",
        "report-overlay",
        "report-name",
        "report-summary",
        "report-cases",
        "report-close",
        "modal-overlay",
        "modal-title",
        "modal-message",
        "modal-input",
        "modal-confirm",
        "modal-cancel",
        "btn-copy-console",
        "btn-clear-console",
        "console-body",
        "console-drawer",
        "drawer-resizer",
        "console-toggle",
        "console-unread",
        "statusbar-info",
        "toggle-sidebar",
        "toggle-repo",
        "edge-sidebar",
        "edge-repo",
        "edge-console"
    ];
    ids.forEach((id) => { elements[id] = document.getElementById(id); });
}

/**
 * Escapes text for safe interpolation into innerHTML.
 *
 * Behavior:
 * - Replaces &, <, >, " and ' with their HTML entities.
 *
 * @param {*} value - The value to escape (coerced to string).
 * @returns {string} The escaped text.
 */
function getEscapedHtml(value) {
    return String(value).replace(/[&<>"']/g, (character) =>
        ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[character]));
}

/**
 * Returns the current time as a zero-padded HH:MM:SS string.
 *
 * @returns {string} The formatted local time.
 */
function getTimestamp() {
    const date = new Date();
    const pad = (value) => String(value).padStart(2, '0');
    return `${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`;
}

/**
 * Appends a timestamped line to the console drawer.
 *
 * Behavior:
 * - Renders the line with the given kind class (info/fail/warn/muted).
 * - Auto-scrolls to the newest output.
 * - Flags an unread indicator when the drawer is collapsed.
 *
 * @param {string} text - The message text.
 * @param {string} [kind] - Optional console line kind/class.
 * @returns {void}
 */
function writeLog(text, kind = '') {
    // Build the timestamped line.
    const line = document.createElement('div');
    line.className = `con-line ${kind}`.trim();

    const time = document.createElement('span');
    time.className = 'con-time';
    time.textContent = `[${getTimestamp()}]`;

    line.appendChild(time);
    line.appendChild(document.createTextNode(text));
    elements['console-body'].appendChild(line);
    elements['console-body'].scrollTop = elements['console-body'].scrollHeight;

    // Surface an unread indicator when output arrives while collapsed.
    if (!state.consoleOpen) {
        state.consoleUnread = true;
        showConsoleState();
    }
}

/**
 * Toggles the console drawer open/closed.
 *
 * Behavior:
 * - When opening, clears the unread flag and jumps to the latest output.
 *
 * @returns {void}
 */
function switchConsole() {
    state.consoleOpen = !state.consoleOpen;
    if (state.consoleOpen) {
        state.consoleUnread = false;
        // Jump to the latest output when opening.
        elements['console-body'].scrollTop = elements['console-body'].scrollHeight;
    }
    showConsoleState();
    requestSave();
}

/**
 * Reflects the console state in the DOM.
 *
 * Behavior:
 * - Updates drawer visibility, the toggle highlight, the unread dot, and the edge handle.
 *
 * @returns {void}
 */
function showConsoleState() {
    elements['console-drawer'].hidden = !state.consoleOpen;
    elements['console-toggle'].classList.toggle('active', state.consoleOpen);
    elements['console-unread'].hidden = state.consoleOpen || !state.consoleUnread;
    if (elements['edge-console']) {
        elements['edge-console'].classList.toggle('visible', !state.consoleOpen);
    }
}

/**
 * Clears all console output.
 *
 * @returns {void}
 */
function clearConsole() {
    elements['console-body'].innerHTML = '';
}

/**
 * Copies the console output to the clipboard.
 *
 * Behavior:
 * - Writes the drawer's text to the clipboard and logs the outcome.
 *
 * @returns {Promise<void>}
 */
async function copyConsole() {
    const text = elements['console-body'].innerText;
    try {
        await navigator.clipboard.writeText(text);
        writeLog('Console output copied to clipboard.', 'muted');
    } catch {
        writeLog('Copy failed: clipboard unavailable.', 'warn');
    }
}

/* ===== Themed confirm dialog (replaces native confirm) ===== */

/**
 * Shows a themed confirm dialog and resolves with the user's choice.
 *
 * Behavior:
 * - Fills the modal text/labels and wires OK/Cancel/overlay/keyboard handlers.
 * - Resolves true on OK/Enter and false on Cancel/Escape/overlay click.
 * - Removes its handlers when dismissed.
 *
 * @param {object} options - Dialog options.
 * @param {string} options.title - The dialog title.
 * @param {string} options.message - The dialog body text.
 * @param {string} [options.confirmLabel] - The confirm button label.
 * @param {string} [options.cancelLabel] - The cancel button label.
 * @returns {Promise<boolean>} True when confirmed, false otherwise.
 */
function confirmDialog({ title, message, confirmLabel = 'Confirm', cancelLabel = 'Cancel' }) {
    return new Promise((resolve) => {
        elements['modal-title'].textContent = title;
        elements['modal-message'].textContent = message;
        elements['modal-input'].hidden = true;   // confirm dialogs have no text field
        elements['modal-confirm'].textContent = confirmLabel;
        elements['modal-cancel'].textContent = cancelLabel;
        elements['modal-overlay'].hidden = false;
        elements['modal-confirm'].focus();

        // Remove all handlers and hide the modal.
        const cleanup = () => {
            elements['modal-overlay'].hidden = true;
            elements['modal-confirm'].removeEventListener('click', onOk);
            elements['modal-cancel'].removeEventListener('click', onCancel);
            elements['modal-overlay'].removeEventListener('mousedown', onOverlay);
            document.removeEventListener('keydown', onKey);
        };
        const onOk = () => { cleanup(); resolve(true); };
        const onCancel = () => { cleanup(); resolve(false); };
        const onOverlay = (event) => {
            if (event.target === elements['modal-overlay']) {
                onCancel();
            }
        };
        const onKey = (event) => {
            if (event.key === 'Escape') {
                onCancel();
            } else if (event.key === 'Enter') {
                onOk();
            }
        };

        elements['modal-confirm'].addEventListener('click', onOk);
        elements['modal-cancel'].addEventListener('click', onCancel);
        elements['modal-overlay'].addEventListener('mousedown', onOverlay);
        document.addEventListener('keydown', onKey);
    });
}

/**
 * Shows a themed prompt dialog with a text field and resolves with the input.
 *
 * Behavior:
 * - Reuses the shared modal overlay, revealing its text input seeded with
 *   `defaultValue` (pre-selected for quick replacement).
 * - Resolves the trimmed text on OK/Enter, or null on Cancel/Escape/overlay.
 * - Rejects an empty value (OK/Enter do nothing until something is typed).
 *
 * @param {object} options - Dialog options.
 * @param {string} options.title - The dialog title.
 * @param {string} [options.message] - The dialog body text.
 * @param {string} [options.defaultValue] - The initial input value.
 * @param {string} [options.confirmLabel] - The confirm button label.
 * @param {string} [options.cancelLabel] - The cancel button label.
 * @returns {Promise<string|null>} The entered text, or null when dismissed.
 */
function promptDialog({ title, message = '', defaultValue = '', confirmLabel = 'Save', cancelLabel = 'Cancel' }) {
    return new Promise((resolve) => {
        const input = elements['modal-input'];
        elements['modal-title'].textContent = title;
        elements['modal-message'].textContent = message;
        elements['modal-confirm'].textContent = confirmLabel;
        elements['modal-cancel'].textContent = cancelLabel;
        input.hidden = false;
        input.value = defaultValue;
        elements['modal-overlay'].hidden = false;
        input.focus();
        input.select();

        // Remove all handlers, hide the modal, and re-hide the input.
        const cleanup = () => {
            elements['modal-overlay'].hidden = true;
            input.hidden = true;
            elements['modal-confirm'].removeEventListener('click', onOk);
            elements['modal-cancel'].removeEventListener('click', onCancel);
            elements['modal-overlay'].removeEventListener('mousedown', onOverlay);
            document.removeEventListener('keydown', onKey);
        };
        const onOk = () => {
            const value = input.value.trim();
            if (!value) {
                return;   // require a non-empty name
            }
            cleanup();
            resolve(value);
        };
        const onCancel = () => { cleanup(); resolve(null); };
        const onOverlay = (event) => {
            if (event.target === elements['modal-overlay']) {
                onCancel();
            }
        };
        const onKey = (event) => {
            if (event.key === 'Escape') {
                onCancel();
            } else if (event.key === 'Enter') {
                onOk();
            }
        };

        elements['modal-confirm'].addEventListener('click', onOk);
        elements['modal-cancel'].addEventListener('click', onCancel);
        elements['modal-overlay'].addEventListener('mousedown', onOverlay);
        document.addEventListener('keydown', onKey);
    });
}

/**
 * Counts how many tests carry each mark.
 *
 * Behavior:
 * - Tests with no marks are counted under the synthetic "unmarked" key.
 *
 * @returns {Map<string, number>} A map of mark -> test count.
 */
function getMarkCounts() {
    const counts = new Map();
    state.tests.forEach((test) => {
        const marks = test.marks?.length ? test.marks : [UNMARKED];
        marks.forEach((mark) => counts.set(mark, (counts.get(mark) || 0) + 1));
    });
    return counts;
}

/**
 * Tests whether a test matches the current text filter.
 *
 * Behavior:
 * - An empty filter matches everything.
 * - Otherwise matches the lowercased name/file/marks against the query.
 *
 * @param {object} test - The test to check.
 * @returns {boolean} True when the test matches the text filter.
 */
function testTextMatch(test) {
    const query = state.filterText.trim().toLowerCase();
    if (!query) {
        return true;
    }
    const haystack = [test.name, test.file, ...(test.marks || [])].join(' ').toLowerCase();
    return haystack.includes(query);
}

/**
 * Tests whether a test matches the current mark selection.
 *
 * Behavior:
 * - No selected marks matches everything.
 * - Tests with no marks match only when "unmarked" is selected.
 *
 * @param {object} test - The test to check.
 * @returns {boolean} True when the test matches the mark filter.
 */
function testMarkMatch(test) {
    if (state.selectedMarks.size === 0) {
        return true;
    }
    const marks = test.marks?.length ? test.marks : [UNMARKED];
    return marks.some((mark) => state.selectedMarks.has(mark));
}

/**
 * Returns the tests visible under the current text + mark filters.
 *
 * @returns {Array<object>} The filtered tests.
 */
function getVisibleTests() {
    return state.tests.filter((test) => testTextMatch(test) && testMarkMatch(test));
}

/**
 * Sets the current status and reflects it on the status pill.
 *
 * @param {string} status - One of idle|discovering|ready|running|scheduled|failed.
 * @returns {void}
 */
function setStatus(status) {
    state.status = status;
    elements['status-pill'].className = `status-pill status-${status}`;
    elements['status-text'].textContent = STATUS_LABEL[status] || status;
}

/**
 * Re-renders the whole UI from the current state and requests a save.
 *
 * Behavior:
 * - Refreshes every region (folder, interpreter, marks, tree, plan, repos,
 *   reports, accordion, counts, schedules, buttons, status bar, console, toggles).
 *
 * @returns {void}
 */
function showApp() {
    showFolder();
    showInterpreter();
    showMarkTrigger();

    if (state.markPanelOpen) {
        updateMarkOptions();
    }

    showTree();
    showPlan();
    showRepo();
    showReports();
    showAllure();
    showAccordion();
    showCounts();
    showSchedules();
    showButtons();
    showStatusbar();
    showConsoleState();
    showLayoutToggles();
    requestSave();
}

/**
 * Updates the status bar text (status + discovered test count).
 *
 * @returns {void}
 */
function showStatusbar() {
    const label = STATUS_LABEL[state.status] || state.status;
    elements['statusbar-info'].innerHTML =
        `${label} &bull; <strong>${state.tests.length}</strong> tests`;
}

/**
 * Updates the header's selected-folder path and tooltip.
 *
 * @returns {void}
 */
function showFolder() {
    elements['header-folder-path'].textContent = state.folderPath || 'No folder selected';
    elements['btn-select-folder'].title = state.folderPath
        ? `Tests folder: ${state.folderPath}`
        : 'No folder selected';
}

/**
 * Returns a short, human label for an interpreter's validation status.
 *
 * @param {object} interpreter - The interpreter entry.
 * @returns {string} e.g. "Python 3.12 · pytest 9.0.3", "no pytest", or "not runnable".
 */
function getInterpreterStatusText(interpreter) {
    if (!interpreter) {
        return '';
    }

    if (interpreter.broken || !interpreter.version) {
        return 'not runnable';
    }
    
    const pytestText = interpreter.pytest ? `pytest ${interpreter.pytest}` : 'no pytest';
    return `Python ${interpreter.version} · ${pytestText}`;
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
    if (!state.folderPath) {
        state.interpreters = [];
        state.interpreter = null;
        showInterpreter();
        showButtons();
        return;
    }
    state.interpreterScanning = true;
    showInterpreter();
    showButtons();

    let list = [];
    try {
        const result = await testClient.findInterpreters({ folder: state.folderPath });
        list = (result?.interpreters) || [];
    } catch (error) {
        writeLog(`Interpreter scan failed: ${error.message}`, 'fail');
    }

    state.interpreters = list;
    state.interpreter = getPreferredInterpreter(list, preferPath);
    state.interpreterScanning = false;
    showInterpreter();
    showButtons();
}

/**
 * Updates the interpreter trigger label/title and (when open) its option list.
 *
 * @returns {void}
 */
function showInterpreter() {
    const label = elements['interp-trigger-label'];
    elements['interp-trigger'].disabled = !state.folderPath || state.interpreterScanning;

    if (!state.folderPath) {
        label.textContent = 'Select a folder first';
    } else if (state.interpreterScanning) {
        label.textContent = 'Scanning interpreters…';
    } else if (state.interpreter) {
        label.textContent = `${state.interpreter.name} — ${getInterpreterStatusText(state.interpreter)}`;
    } else {
        label.textContent = 'No interpreter found — Browse…';
    }
    elements['interp-trigger'].title = state.interpreter ? state.interpreter.path : '';
    if (state.interpreterPanelOpen) {
        showInterpreterOptions();
    }
}

/**
 * Renders the interpreter dropdown's option rows.
 *
 * Behavior:
 * - Shows an empty/scanning placeholder when there are no interpreters.
 * - Promotes the selected interpreter to the top; each row shows name, source,
 *   and a colored pytest status.
 *
 * @returns {void}
 */
function showInterpreterOptions() {
    const box = elements['interp-options'];
    box.innerHTML = '';

    if (state.interpreters.length === 0) {
        const empty = document.createElement('div');
        empty.className = 'interp-options-empty';
        empty.textContent = state.interpreterScanning ? 'Scanning…' : 'No interpreters found.';
        box.appendChild(empty);
        return;
    }

    // Promote the selected interpreter to the top of the list.
    let ordered = state.interpreters;

    if (state.interpreter) {
        const selected = state.interpreter;
        ordered = [selected, ...state.interpreters.filter((entry) => entry.path !== selected.path)];
    }

    ordered.forEach((interpreter) => {
        const isSelected = state.interpreter && state.interpreter.path === interpreter.path;
        const hasPytest = !interpreter.broken && interpreter.pytest;
        const row = document.createElement('button');
        row.type = 'button';
        row.className = `interp-option${isSelected ? ' selected' : ''}`;
        row.title = interpreter.path;
        row.innerHTML =
            `<span class="interp-name">${getEscapedHtml(interpreter.name)}`
            + `<span class="interp-src">${interpreter.source}</span></span>`
            + `<span class="interp-meta ${hasPytest ? 'ok' : 'warn'}">${getEscapedHtml(getInterpreterStatusText(interpreter))}</span>`;
        row.addEventListener('click', () => selectInterpreter(interpreter));
        box.appendChild(row);
    });
}

/**
 * Selects an interpreter and refreshes the picker + buttons.
 *
 * @param {object} interpreter - The interpreter to select.
 * @returns {void}
 */
function selectInterpreter(interpreter) {
    state.interpreter = interpreter;
    closeInterpreterPanel();
    showInterpreter();
    showButtons();
    requestSave();
}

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
    closeInterpreterPanel();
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
 * Opens the interpreter dropdown and wires its dismiss/reposition listeners.
 *
 * Behavior:
 * - No-op when no folder is selected or a scan is in progress.
 *
 * @returns {void}
 */
function openInterpreterPanel() {
    if (!state.folderPath || state.interpreterScanning) {
        return;
    }
    state.interpreterPanelOpen = true;
    elements['interp-panel'].hidden = false;
    elements['interp-trigger'].classList.add('open');
    showInterpreterOptions();
    setInterpreterPanelPosition();

    document.addEventListener('mousedown', closeInterpreterPanelOnOutside);
    document.addEventListener('keydown', closeInterpreterPanelOnEscape);
    window.addEventListener('resize', setInterpreterPanelPosition);
}

/**
 * Closes the interpreter dropdown and removes its listeners.
 *
 * @returns {void}
 */
function closeInterpreterPanel() {
    state.interpreterPanelOpen = false;
    elements['interp-panel'].hidden = true;
    elements['interp-trigger'].classList.remove('open');

    document.removeEventListener('mousedown', closeInterpreterPanelOnOutside);
    document.removeEventListener('keydown', closeInterpreterPanelOnEscape);
    window.removeEventListener('resize', setInterpreterPanelPosition);
}

/**
 * Toggles the interpreter dropdown open/closed.
 *
 * @returns {void}
 */
function switchInterpreterPanel() {
    if (state.interpreterPanelOpen) {
        closeInterpreterPanel();
    } else {
        openInterpreterPanel();
    }
}

/**
 * Positions the interpreter dropdown beneath its trigger.
 *
 * @returns {void}
 */
function setInterpreterPanelPosition() {
    const rect = elements['interp-trigger'].getBoundingClientRect();
    const panel = elements['interp-panel'];
    panel.style.width = `${rect.width}px`;
    panel.style.left = `${rect.left}px`;
    panel.style.top = `${rect.bottom + 4}px`;
}

/**
 * Closes the interpreter dropdown when a pointer press lands outside it.
 *
 * @param {MouseEvent} event - The pointer event.
 * @returns {void}
 */
function closeInterpreterPanelOnOutside(event) {
    if (!elements['interp-panel'].contains(event.target) && !elements['interp-trigger'].contains(event.target)) {
        closeInterpreterPanel();
    }
}

/**
 * Closes the interpreter dropdown on the Escape key.
 *
 * @param {KeyboardEvent} event - The keyboard event.
 * @returns {void}
 */
function closeInterpreterPanelOnEscape(event) {
    if (event.key === 'Escape') {
        closeInterpreterPanel();
    }
}

/* ===== Mark filter dropdown ===== */

/**
 * Comparator that orders marks: selected first, then A–Z, "unmarked" pinned last.
 *
 * @param {string} left - The first mark.
 * @param {string} right - The second mark.
 * @returns {number} A standard comparator result (-1/0/1).
 */
function compareMarks(left, right) {
    const leftSelected = state.selectedMarks.has(left);
    const rightSelected = state.selectedMarks.has(right);

    if (leftSelected !== rightSelected) {
        return leftSelected ? -1 : 1;
    }

    if (left === UNMARKED) {
        return 1;
    }

    if (right === UNMARKED) {
        return -1;
    }

    return left.localeCompare(right);
}

/**
 * Updates the mark trigger's enabled state and label.
 *
 * @returns {void}
 */
function showMarkTrigger() {
    const hasMarks = getMarkCounts().size > 0;
    const count = state.selectedMarks.size;

    const messageText = count === 0 ? 'All marks' : `${count} selected`;

    elements['mark-trigger'].disabled = !hasMarks;
    elements['mark-trigger-label'].textContent = hasMarks
        ? messageText
        : 'No marks yet';
}

/**
 * Returns the marks shown in the panel (after the search filter), in display order.
 *
 * @returns {string[]} The ordered, filtered mark names.
 */
function getPanelMarks() {
    const query = state.markSearch.trim().toLowerCase();

    return [...getMarkCounts().keys()]
        .filter((mark) => !query || mark.toLowerCase().includes(query))
        .sort(compareMarks);
}

/**
 * Renders the mark dropdown's option rows (on open and on search change).
 *
 * @returns {void}
 */
function showMarkOptions() {
    const counts = getMarkCounts();
    const marks = getPanelMarks();

    elements['mark-options'].innerHTML = '';

    if (marks.length === 0) {
        const empty = document.createElement('div');
        empty.className = 'mark-options-empty';
        empty.textContent = counts.size === 0 ? 'No marks discovered.' : 'No marks match.';
        elements['mark-options'].appendChild(empty);
        return;
    }

    marks.forEach((mark) => {
        const checked = state.selectedMarks.has(mark);
        const row = document.createElement('label');
        row.className = 'mark-option' + (checked ? ' checked' : '');
        row.dataset.mark = mark;
        row.innerHTML =
            `<input type="checkbox" ${checked ? 'checked' : ''} />` +
            `<span class="mark-option-name"></span>` +
            `<span class="mark-option-count">${counts.get(mark)}</span>`;
        row.querySelector('.mark-option-name').textContent = mark;
        row.querySelector('input').addEventListener('change', () => switchMark(mark));
        elements['mark-options'].appendChild(row);
    });
}

/**
 * Refreshes checked states of existing rows without reordering (after a toggle).
 *
 * @returns {void}
 */
function updateMarkOptions() {
    elements['mark-options'].querySelectorAll('.mark-option').forEach((row) => {
        const checked = state.selectedMarks.has(row.dataset.mark);
        row.classList.toggle('checked', checked);
        const box = row.querySelector('input');
        if (box) {
            box.checked = checked;
        }
    });
}

/**
 * Toggles a mark in the active selection and re-renders.
 *
 * @param {string} mark - The mark to toggle.
 * @returns {void}
 */
function switchMark(mark) {
    if (state.selectedMarks.has(mark)) {
        state.selectedMarks.delete(mark);
    } else {
        state.selectedMarks.add(mark);
    }
    showApp(); // updates list, counts, trigger chips, and syncs option states
}

/**
 * Opens the mark dropdown, builds its options, and wires its listeners.
 *
 * @returns {void}
 */
function openMarkPanel() {
    state.markPanelOpen = true;
    state.markSearch = '';
    elements['mark-search'].value = '';
    elements['mark-panel'].hidden = false;
    elements['mark-trigger'].classList.add('open');
    showMarkOptions();
    setMarkPanelPosition();
    elements['mark-search'].focus();

    document.addEventListener('mousedown', closeMarkPanelOnOutside);
    document.addEventListener('keydown', closeMarkPanelOnEscape);
    window.addEventListener('resize', setMarkPanelPosition);
    if (elements['sidebar']) {
        elements['sidebar'].addEventListener('scroll', setMarkPanelPosition);
    }
}

/**
 * Closes the mark dropdown and removes its listeners.
 *
 * @returns {void}
 */
function closeMarkPanel() {
    state.markPanelOpen = false;
    elements['mark-panel'].hidden = true;
    elements['mark-trigger'].classList.remove('open');

    document.removeEventListener('mousedown', closeMarkPanelOnOutside);
    document.removeEventListener('keydown', closeMarkPanelOnEscape);
    window.removeEventListener('resize', setMarkPanelPosition);
    if (elements['sidebar']) {
        elements['sidebar'].removeEventListener('scroll', setMarkPanelPosition);
    }
}

/**
 * Toggles the mark dropdown open/closed.
 *
 * @returns {void}
 */
function switchMarkPanel() {
    if (state.markPanelOpen) {
        closeMarkPanel();
    } else {
        openMarkPanel();
    }
}

/**
 * Anchors the fixed mark panel under its trigger, flipping above on overflow.
 *
 * @returns {void}
 */
function setMarkPanelPosition() {
    const rect = elements['mark-trigger'].getBoundingClientRect();
    const panel = elements['mark-panel'];
    panel.style.width = `${rect.width}px`;
    panel.style.left = `${rect.left}px`;

    const gap = 4;
    const spaceBelow = window.innerHeight - rect.bottom;
    const panelHeight = panel.offsetHeight;
    if (spaceBelow < panelHeight + gap && rect.top > spaceBelow) {
        panel.style.top = `${Math.max(8, rect.top - panelHeight - gap)}px`;
    } else {
        panel.style.top = `${rect.bottom + gap}px`;
    }
}

/**
 * Closes the mark dropdown when a pointer press lands outside it.
 *
 * @param {MouseEvent} event - The pointer event.
 * @returns {void}
 */
function closeMarkPanelOnOutside(event) {
    if (!elements['mark-panel'].contains(event.target) && !elements['mark-trigger'].contains(event.target)) {
        closeMarkPanel();
    }
}

/**
 * Closes the mark dropdown on the Escape key.
 *
 * @param {KeyboardEvent} event - The keyboard event.
 * @returns {void}
 */
function closeMarkPanelOnEscape(event) {
    if (event.key === 'Escape') {
        closeMarkPanel();
    }
}

/**
 * Updates the four count badges (total/visible/plan/checked).
 *
 * @returns {void}
 */
function showCounts() {
    elements['count-total'].textContent = state.tests.length;
    elements['count-visible'].textContent = getVisibleTests().length;
    elements['count-plan'].textContent = state.plan.length;
    elements['count-checked'].textContent = state.plan.filter((item) => item.checked).length;
}

/**
 * Returns markup for an empty-state placeholder.
 *
 * @param {string} icon - The icon HTML.
 * @param {string} title - The heading text.
 * @param {string} subtitle - The supporting text.
 * @returns {string} The empty-state HTML.
 */
function writeEmptyState(icon, title, subtitle) {
    return `
        <div class="empty">
            <div class="empty-icon">${icon}</div>
            <div class="empty-title">${title}</div>
            <div class="empty-sub">${subtitle}</div>
        </div>`;
}

/* ===== Testing Tree (file-path tree, drag source) ===== */

/**
 * Creates a nested tree from each visible test's file path.
 *
 * Behavior:
 * - Branch nodes are directories/files; leaf entries are the tests on the file node.
 *
 * @param {Array<object>} tests - The visible tests.
 * @returns {object} The synthetic root node.
 */
function newFileTree(tests) {
    const root = { name: '', path: '', children: new Map(), tests: [] };
    tests.forEach((test) => {
        const parts = (test.file || 'unknown').split('/').filter(Boolean);
        let node = root;
        let path = '';
        parts.forEach((part) => {
            path = path ? `${path}/${part}` : part;
            if (!node.children.has(part)) {
                node.children.set(part, { name: part, path, children: new Map(), tests: [] });
            }
            node = node.children.get(part);
        });
        node.tests.push(test);
    });
    return root;
}

/**
 * Returns a node's child nodes sorted by name.
 *
 * @param {object} node - The tree node.
 * @returns {Array<object>} The sorted child nodes.
 */
function getSortedChildren(node) {
    return [...node.children.values()].sort((left, right) => left.name.localeCompare(right.name));
}

/**
 * Returns all test ids under a node, in display order (child dirs/files, then tests).
 *
 * @param {object} node - The tree node.
 * @returns {string[]} The contained test ids.
 */
function getNodeTestIds(node) {
    let ids = [];
    getSortedChildren(node).forEach((child) => { ids = ids.concat(getNodeTestIds(child)); });
    node.tests.forEach((test) => ids.push(test.id));
    return ids;
}

/**
 * Renders the testing tree for the visible tests (or an empty state).
 *
 * @returns {void}
 */
function showTree() {
    const list = elements['tree-list'];

    if (!state.folderPath) {
        list.innerHTML = writeEmptyState(FOLDER_ICON, 'No folder selected',
            'Choose a tests folder from the sidebar to begin.');
        return;
    }
    if (state.tests.length === 0) {
        list.innerHTML = writeEmptyState(SEARCH_ICON, 'No tests discovered',
            'Run discovery to populate the tree with pytest tests.');
        return;
    }

    const visible = getVisibleTests();
    if (visible.length === 0) {
        list.innerHTML = writeEmptyState('&#128302;', 'No tests match filter',
            'Adjust the text filter or mark selection to see tests.');
        return;
    }

    list.innerHTML = '';
    const root = newFileTree(visible);
    getSortedChildren(root).forEach((child) => list.appendChild(showTreeNode(child, 0)));
    root.tests.forEach((test) => list.appendChild(showTreeLeaf(test, 0)));
}

/**
 * Renders one branch row (directory/file) plus its children when expanded.
 *
 * @param {object} node - The branch node.
 * @param {number} depth - The indentation depth.
 * @returns {DocumentFragment} The branch fragment.
 */
function showTreeNode(node, depth) {
    const fragment = document.createDocumentFragment();
    const collapsed = state.collapsedNodes.has(node.path);
    const ids = getNodeTestIds(node);

    const row = document.createElement('div');
    row.className = 'tree-row tree-branch';
    row.style.paddingLeft = `${8 + depth * 16}px`;
    row.draggable = true;
    row.title = 'Drag to add all tests here to the plan';
    // Show the top-level "tests" root as "Test Files".
    const label = depth === 0 && node.name === 'tests' ? 'Test Files' : node.name;
    row.innerHTML =
        `<span class="tree-caret${collapsed ? ' collapsed' : ''}">&#9656;</span>` +
        `<span class="tree-name">${label}</span>` +
        `<span class="tree-count">${ids.length}</span>`;

    row.addEventListener('click', () => {
        if (collapsed) {
            state.collapsedNodes.delete(node.path);
        } else {
            state.collapsedNodes.add(node.path);
        }
        showApp();
    });
    enableTreeDrag(row, ids, node.path);
    fragment.appendChild(row);

    if (!collapsed) {
        getSortedChildren(node).forEach((child) => fragment.appendChild(showTreeNode(child, depth + 1)));
        node.tests.forEach((test) => fragment.appendChild(showTreeLeaf(test, depth + 1)));
    }
    return fragment;
}

/**
 * Renders one test leaf row (name + mark chips).
 *
 * @param {object} test - The test.
 * @param {number} depth - The indentation depth.
 * @returns {HTMLElement} The leaf row element.
 */
function showTreeLeaf(test, depth) {
    const row = document.createElement('div');
    row.className = 'tree-row tree-leaf';
    row.style.paddingLeft = `${8 + depth * 16}px`;
    row.draggable = true;
    row.title = 'Drag into the plan';

    const chips = (test.marks || []).map((mark) => `<span class="chip">${mark}</span>`).join('');
    row.innerHTML =
        '<span class="tree-caret"></span>' +
        `<span class="tree-name">${test.name}</span>` +
        `<span class="tree-chips">${chips}</span>`;

    enableTreeDrag(row, [test.id], test.id);
    return row;
}

/**
 * Makes a tree row a drag source that carries test ids into the plan.
 *
 * @param {HTMLElement} rowElement - The draggable row.
 * @param {string[]} ids - The test ids to carry.
 * @param {string} label - The drag's text/plain label.
 * @returns {void}
 */
function enableTreeDrag(rowElement, ids, label) {
    rowElement.addEventListener('dragstart', (event) => {
        runtime.dragPayload = { kind: 'tests', ids };
        event.dataTransfer.effectAllowed = 'copy';
        event.dataTransfer.setData('text/plain', label);
        rowElement.classList.add('dragging');
    });
    rowElement.addEventListener('dragend', () => {
        rowElement.classList.remove('dragging');
        runtime.dragPayload = null;
        clearPlanDropMarkers();
    });
}

/**
 * Renders the plan list (or its empty drop-zone) and the Parallel Tests toggle.
 *
 * @returns {void}
 */
function showPlan() {
    // Plan-level toggle only ("Parallel Tests").
    setSwitch(elements['btn-parallel-plan'], state.planParallel);

    const list = elements['plan-list'];
    list.innerHTML = '';

    if (state.plan.length === 0) {
        const zone = document.createElement('div');
        zone.className = 'plan-empty';
        zone.innerHTML =
            '<div>Drag tests here to build a run plan.</div>' +
            '<div style="font-size:11.5px;">They run top-to-bottom, in this order.</div>';
        list.appendChild(zone);
        return;
    }

    state.plan.forEach((item, index) => list.appendChild(showPlanRow(item, index)));
}

/**
 * Renders one plan row from the item's own data (independent of the tree).
 *
 * Behavior:
 * - Shows handle, checkbox, order, name/path, a status badge, and a remove button.
 * - Wires the checkbox, remove button, and reorder drag.
 *
 * @param {object} item - The plan item.
 * @param {number} index - The zero-based position (shown as index + 1).
 * @returns {HTMLElement} The plan row element.
 */
function showPlanRow(item, index) {
    // The plan is self-contained: render purely from the item's own data,
    // independent of the current tree/discovery.
    const row = document.createElement('div');
    row.className = 'plan-row';
    row.draggable = true;
    row.dataset.uid = item.uid;

    const fullName = item.name || item.testId;
    const fullPath = item.file ? `${item.file}:${item.line}` : item.testId;
    const shortPath = item.file ? `${item.file.split('/').pop()}:${item.line}` : item.testId;

    // Running shows a flat animated dots indicator instead of a text label.
    const isRunning = item.status === 'running';
    const badgeInner = isRunning
        ? '<span class="run-dots"><span></span><span></span><span></span></span>'
        : getStatusLabel(item.status);
    const badgeTitle = isRunning ? ' title="Running"' : '';

    row.innerHTML =
        '<span class="plan-handle" title="Drag to reorder">&#8285;</span>' +
        '<input type="checkbox" class="plan-check" />' +
        `<span class="plan-order">${index + 1}</span>` +
        '<div class="plan-main">' +
        `<span class="plan-name">${fullName}</span>` +
        `<span class="plan-path">${shortPath}</span>` +
        '</div>' +
        `<span class="badge badge-${item.status}"${badgeTitle}>${badgeInner}</span>` +
        '<button type="button" class="plan-remove" title="Remove">&times;</button>';

    // Combined tooltip: full name + full path (set via property — no escaping).
    row.title = `${fullName}\n${fullPath}`;

    const check = row.querySelector('.plan-check');
    check.checked = item.checked;
    check.addEventListener('change', () => {
        item.checked = check.checked;
        showCounts();
        showButtons();
    });

    row.querySelector('.plan-remove').addEventListener('click', () => {
        state.plan = state.plan.filter((other) => other.uid !== item.uid);
        showApp();
    });

    // Reordering: dragging a plan row carries its uid.
    row.addEventListener('dragstart', (event) => {
        runtime.dragPayload = { kind: 'plan', uid: item.uid };
        event.dataTransfer.effectAllowed = 'move';
        event.dataTransfer.setData('text/plain', String(item.uid));
        row.classList.add('dragging');
    });
    row.addEventListener('dragend', () => {
        row.classList.remove('dragging');
        runtime.dragPayload = null;
        clearPlanDropMarkers();
    });

    return row;
}

/**
 * Maps a plan/test status to its display label.
 *
 * @param {string} status - The status key.
 * @returns {string} The human-readable label.
 */
function getStatusLabel(status) {
    return {
        'not-run': 'Not Run', queued: 'Queued', running: 'Running',
        passed: 'Passed', failed: 'Failed', skipped: 'Skipped'
    }[status] || status;
}

/**
 * Builds a self-contained plan item from a test id.
 *
 * Behavior:
 * - Snapshots the test's data plus its source folder/expression so the item no
 *   longer depends on the tree after being added. Each item gets a fresh uid.
 *
 * @param {string} testId - The test id to capture.
 * @returns {object} The new plan item.
 */
function newPlanItem(testId) {
    const test = findTest(testId) || {};
    return {
        uid: runtime.nextUid++,
        testId,
        status: 'not-run',
        checked: true,
        name: test.name || testId,
        file: test.file || '',
        line: test.line || 0,
        marks: Array.isArray(test.marks) ? test.marks : [],
        folder: state.folderPath,
        expression: state.expression
    };
}

/**
 * Inserts new plan items (duplicates allowed) at a given index.
 *
 * @param {string[]} ids - The test ids to add.
 * @param {number} [atIndex] - The insertion index (default: end of plan).
 * @returns {void}
 */
function addTestsToPlan(ids, atIndex = state.plan.length) {
    const items = ids.map(newPlanItem);
    state.plan.splice(atIndex, 0, ...items);
    showApp();
}

/**
 * Moves a plan item to a new index.
 *
 * @param {number} uid - The item's uid.
 * @param {number} atIndex - The destination index.
 * @returns {void}
 */
function movePlanItem(uid, atIndex) {
    const from = state.plan.findIndex((item) => item.uid === uid);
    if (from === -1) {
        return;
    }
    const [item] = state.plan.splice(from, 1);
    // Adjust target when removing an earlier element shifts indices left.
    const target = from < atIndex ? atIndex - 1 : atIndex;
    state.plan.splice(limitNumber(target, 0, state.plan.length), 0, item);
    showApp();
}

/**
 * Clears all discovered tests from the tree (after confirmation).
 *
 * Behavior:
 * - Leaves the plan untouched; resets marks/collapsed state and idle status.
 *
 * @returns {Promise<void>}
 */
async function clearTree() {
    if (state.tests.length === 0) {
        return;
    }
    const confirmed = await confirmDialog({
        title: 'Clear tree',
        message: 'This clears all discovered tests from the tree. You will need to run ' +
            'Discover again to repopulate it. The plan is unaffected. Continue?',
        confirmLabel: 'Clear tree',
        cancelLabel: 'Cancel'
    });
    if (!confirmed) {
        return;
    }
    state.tests = [];
    state.selectedMarks.clear();
    state.collapsedNodes.clear();
    if (runtime.activeRuns === 0) {
        updateIdleStatus();
    }
    writeLog('Tree cleared. Run Discover to repopulate.', 'muted');
    showApp();
}

/**
 * Clears the entire plan (after a strong confirmation).
 *
 * @returns {Promise<void>}
 */
async function clearPlan() {
    if (state.plan.length === 0) {
        return;
    }
    const confirmed = await confirmDialog({
        title: 'Clear plan',
        message: `Are you sure? This will permanently remove all ${state.plan.length} item(s) ` +
            'from the plan. This action cannot be undone — consider saving the plan first ' +
            '(File ▸ Save Plan).',
        confirmLabel: 'Clear plan',
        cancelLabel: 'Cancel'
    });
    if (!confirmed) {
        return;
    }
    state.plan = [];
    showApp();
}

/**
 * Creates a rich, portable snapshot of the current plan + context.
 *
 * @returns {object} The serializable g4-pytest-plan object.
 */
function newPlanJson() {
    return {
        type: 'g4-pytest-plan',
        version: 1,
        savedAt: new Date().toISOString(),
        folderPath: state.folderPath,
        expression: state.expression,
        parallel: state.planParallel,
        items: state.plan.map((item) => ({
            testId: item.testId,
            name: item.name || '',
            file: item.file || '',
            line: item.line || 0,
            marks: Array.isArray(item.marks) ? item.marks : [],
            checked: !!item.checked,
            folder: item.folder || '',
            expression: item.expression || ''
        }))
    };
}

/**
 * Builds the default plan file name (no extension).
 *
 * @returns {string} A name like "g4-plan-2026-06-16T14-30-05-123Z".
 */
function getDefaultPlanName() {
    // Same convention + timestamp format as report files (g4-run-<stamp>).
    return `g4-plan-${new Date().toISOString().replace(/[:.]/g, '-')}`;
}

/**
 * Saves the current plan to a JSON file via the native dialog.
 *
 * @returns {Promise<void>}
 */
async function savePlan() {
    const data = newPlanJson();
    const result = await globalThis.g4.savePlan(data, `${getDefaultPlanName()}.json`);
    if (!result || result.canceled) {
        writeLog('Save plan canceled.', 'muted');
        return;
    }
    writeLog(`Plan saved: ${result.filePath} (${data.items.length} items).`, 'info');
}

/**
 * Imports a plan from a JSON file via the native dialog (replace mode).
 *
 * Behavior:
 * - Confirms before discarding a non-empty plan (Replace/Cancel), then replaces.
 *   (Dragging a plan from the repository is the append-aware path; import always
 *   replaces.)
 *
 * @returns {Promise<void>}
 */
async function loadPlan() {
    const result = await globalThis.g4.loadPlan();
    if (!result || result.canceled) {
        writeLog('Load plan canceled.', 'muted');
        return;
    }
    if (result.error) {
        writeLog(`Load failed: ${result.error}`, 'fail');
        return;
    }
    // Importing replaces the current plan — confirm first when one exists.
    if (state.plan.length > 0) {
        const source = result.filePath.split(/[\\/]/).pop();
        const confirmed = await confirmDialog({
            title: 'Replace plan',
            message: `Replace the current plan with "${source}"?`,
            confirmLabel: 'Replace',
            cancelLabel: 'Cancel'
        });
        if (!confirmed) {
            writeLog('Import plan canceled.', 'muted');
            return;
        }
    }
    setLoadedPlan(result.plan, result.filePath);
}

/**
 * Joins a directory and a name using the directory's own separator.
 *
 * @param {string} directory - The directory path.
 * @param {string} name - The trailing segment to append.
 * @returns {string} The combined path.
 */
function joinPath(directory, name) {
    // Infer the separator from the directory (Windows paths use "\").
    const separator = directory.includes('\\') ? '\\' : '/';
    return `${directory.replace(/[\\/]+$/, '')}${separator}${name}`;
}

/**
 * Saves the current plan into the plans repository folder.
 *
 * Behavior:
 * - Targets the selected plans folder, else a hidden ".repositories" folder
 *   under the rootdir (created on write); warns when there is no base folder.
 * - Prompts for a file name (default "plan-<timestamp>"), then writes silently
 *   without changing or re-scanning the repository panel.
 *
 * @returns {Promise<void>}
 */
async function savePlanToRepo() {
    if (state.plan.length === 0) {
        writeLog('Nothing to save — the plan is empty.', 'warn');
        return;
    }
    const base = state.rootdir || state.folderPath;
    const folder = state.repoFolderPath || (base ? joinPath(base, '.repositories') : '');
    if (!folder) {
        writeLog('Select a tests folder or a plans-repository folder first.', 'warn');
        return;
    }

    const name = await promptDialog({
        title: 'Save plan to repository',
        message: `Saving into ${folder}`,
        defaultValue: getDefaultPlanName(),
        confirmLabel: 'Save'
    });
    if (name === null) {
        writeLog('Save to repository canceled.', 'muted');
        return;
    }

    // Sanitize the name and ensure a .json extension.
    let fileName = name.replace(/[\\/:*?"<>|]/g, '_');
    if (!/\.json$/i.test(fileName)) {
        fileName += '.json';
    }

    const result = await globalThis.g4.savePlanToFolder(newPlanJson(), folder, fileName);
    if (!result || result.error) {
        writeLog(`Save to repository failed: ${(result?.error) || 'unknown error'}`, 'fail');
        return;
    }
    writeLog(`Plan saved to repository: ${result.filePath} (${state.plan.length} items).`, 'info');
}

/**
 * Maps a plan file's items into live plan rows (fresh uids, embedded metadata).
 *
 * @param {object} plan - The parsed plan file.
 * @returns {Array<object>|null} The plan rows, or null when the file is invalid.
 */
function getPlanItemsFromFile(plan) {
    if (!plan || plan.type !== 'g4-pytest-plan' || !Array.isArray(plan.items)) {
        return null;
    }
    return plan.items.map((item) => ({
        uid: runtime.nextUid++,
        testId: item.testId,
        status: 'not-run',
        checked: item.checked !== false,
        name: item.name || item.testId,
        file: item.file || '',
        line: item.line || 0,
        marks: Array.isArray(item.marks) ? item.marks : [],
        folder: item.folder || '',
        expression: item.expression || ''
    }));
}

/**
 * Replaces the plan with a loaded file's contents (lenient restore).
 *
 * @param {object} plan - The parsed plan file.
 * @param {string} source - A label for the source (path/name) used in logs.
 * @returns {void}
 */
function setLoadedPlan(plan, source) {
    const items = getPlanItemsFromFile(plan);
    if (!items) {
        writeLog('Load failed: not a valid G4 plan file.', 'fail');
        return;
    }
    state.plan = items;
    state.planParallel = !!plan.parallel;   // plan-level flag travels with the plan
    writeLog(`Plan loaded: ${source} (${items.length} items).`, 'info');
    showApp();
}

/**
 * Appends a loaded file's items to the end of the current plan.
 *
 * @param {object} plan - The parsed plan file.
 * @param {string} source - A label for the source (path/name) used in logs.
 * @returns {void}
 */
function addLoadedPlan(plan, source) {
    const items = getPlanItemsFromFile(plan);
    if (!items) {
        writeLog('Load failed: not a valid G4 plan file.', 'fail');
        return;
    }
    state.plan.push(...items);
    writeLog(`Plan appended: ${source} (+${items.length} items).`, 'info');
    showApp();
}

/* ===== Test Plans Repository ===== */

/**
 * Prompts for a plans folder and lists its plan files.
 *
 * @returns {Promise<void>}
 */
async function selectPlansFolder() {
    const folder = await globalThis.g4.selectTestsFolder();
    if (!folder) {
        return;
    }
    state.repoFolderPath = folder;
    writeLog(`Plans folder selected: ${folder}`, 'info');
    await updateRepo();
}

/**
 * Re-scans the plans folder and refreshes the repository list.
 *
 * @returns {Promise<void>}
 */
async function updateRepo() {
    if (!state.repoFolderPath) {
        return;
    }
    const result = await globalThis.g4.listPlans(state.repoFolderPath);
    state.repoPlans = (result?.plans) || [];
    if (result?.error) {
        writeLog(`Plans scan error: ${result.error}`, 'warn');
    }
    writeLog(`${state.repoPlans.length} plan(s) found in repository.`, 'muted');
    showApp();
}

/**
 * Toggles append-vs-replace mode for loading plans from the repository.
 *
 * @returns {void}
 */
function switchAppendMode() {
    state.appendMode = !state.appendMode;
    showApp();
}

/**
 * Toggles append-vs-replace mode for dropping a report onto the plan.
 *
 * @returns {void}
 */
function switchReportsAppendMode() {
    state.reportsAppendMode = !state.reportsAppendMode;
    showApp();
}

/**
 * Reads a plan file from the repository and loads it (append or replace).
 *
 * Behavior:
 * - In append mode, appends; otherwise replaces (confirming first when a plan exists).
 *
 * @param {string} filePath - The plan file path.
 * @returns {Promise<void>}
 */
async function loadPlanFromRepo(filePath) {
    const result = await globalThis.g4.readPlanFile(filePath);
    if (!result || result.error) {
        writeLog(`Load failed: ${(result?.error) || 'unknown error'}`, 'fail');
        return;
    }
    const source = filePath.split(/[\\/]/).pop();
    if (state.appendMode) {
        addLoadedPlan(result.plan, source);
        return;
    }
    if (state.plan.length > 0) {
        const confirmed = await confirmDialog({
            title: 'Replace plan',
            message: `Replace the current plan with "${source}"?`,
            confirmLabel: 'Replace',
            cancelLabel: 'Cancel'
        });
        if (!confirmed) {
            return;
        }
    }
    setLoadedPlan(result.plan, source);
}

/**
 * Renders the Test Plans Repository (folder header, controls, and list).
 *
 * @returns {void}
 */
function showRepo() {
    elements['repo-folder'].textContent = state.repoFolderPath || 'No folder selected';
    elements['btn-select-plans-folder'].title = state.repoFolderPath
        ? `Plans folder: ${state.repoFolderPath}`
        : 'No folder selected';
    elements['btn-refresh-plans'].disabled = !state.repoFolderPath;

    elements['btn-append-toggle'].classList.toggle('on', state.appendMode);
    elements['btn-append-toggle'].setAttribute('aria-checked', state.appendMode ? 'true' : 'false');

    const list = elements['repo-list'];
    if (!state.repoFolderPath) {
        list.innerHTML = writeEmptyState(FOLDER_ICON, 'No plans folder',
            'Select a folder to list saved test plans.');
        return;
    }
    if (state.repoPlans.length === 0) {
        list.innerHTML = writeEmptyState(SEARCH_ICON, 'No plans found',
            'No valid plan files under this folder. Save a plan, then Refresh.');
        return;
    }

    list.innerHTML = '';
    state.repoPlans.forEach((plan) => list.appendChild(showRepoItem(plan)));
}

/**
 * Renders one repository row for a saved plan (draggable / double-click to load).
 *
 * @param {object} plan - The plan summary { fileName, relativePath, itemCount, path }.
 * @returns {HTMLElement} The repository row element.
 */
function showRepoItem(plan) {
    const item = document.createElement('div');
    item.className = 'repo-item';
    item.draggable = true;
    item.title = 'Drag onto the plan, or double-click, to load';

    const label = plan.fileName.replace(/\.json$/i, '');
    item.innerHTML =
        '<div class="repo-item-main">' +
        `<span class="repo-item-name">${label}</span>` +
        `<span class="repo-item-path">${plan.relativePath}</span>` +
        '</div>' +
        `<span class="repo-item-count">${plan.itemCount}</span>`;

    item.addEventListener('dragstart', (event) => {
        runtime.dragPayload = { kind: 'planFile', path: plan.path };
        event.dataTransfer.effectAllowed = 'copy';
        event.dataTransfer.setData('text/plain', plan.path);
        item.classList.add('dragging');
    });
    item.addEventListener('dragend', () => {
        item.classList.remove('dragging');
        runtime.dragPayload = null;
        clearPlanDropMarkers();
    });
    item.addEventListener('dblclick', () => loadPlanFromRepo(plan.path));

    return item;
}

/**
 * Prompts for a reports folder and lists its JUnit reports.
 *
 * @returns {Promise<void>}
 */
async function selectReportsFolder() {
    const folder = await globalThis.g4.selectTestsFolder();

    if (!folder) {
        return;
    }

    state.reportsFolderPath = folder;
    state.reportDateFilter = '';   // a new folder never opens pre-filtered
    writeLog(`Reports folder selected: ${folder}`, 'info');

    await updateReports();
}

/**
 * Re-scans the reports folder and refreshes the report list.
 *
 * @returns {Promise<void>}
 */
async function updateReports() {
    if (!state.reportsFolderPath) {
        return;
    }
    const result = await globalThis.g4.listReports(state.reportsFolderPath);
    state.reportsList = (result?.reports) || [];

    if (result?.error) {
        writeLog(`Reports scan error: ${result.error}`, 'warn');
    }

    writeLog(`${state.reportsList.length} report(s) found.`, 'muted');

    showApp();
}

/**
 * Renders the Test Reports Repository (folder header and list).
 *
 * @returns {void}
 */
function showReports() {
    elements['reports-folder'].textContent = state.reportsFolderPath || 'No folder selected';
    elements['btn-select-reports-folder'].title = state.reportsFolderPath
        ? `Reports folder: ${state.reportsFolderPath}`
        : 'No folder selected';
    elements['btn-refresh-reports'].disabled = !state.reportsFolderPath;

    elements['btn-reports-append-toggle'].classList.toggle('on', state.reportsAppendMode);
    elements['btn-reports-append-toggle'].setAttribute('aria-checked', state.reportsAppendMode ? 'true' : 'false');

    // Keep the date filter input in sync with state (its Clear lives in the picker).
    elements['report-date-filter'].value = state.reportDateFilter;

    const list = elements['reports-list'];
    if (!state.reportsFolderPath) {
        list.innerHTML = writeEmptyState(FOLDER_ICON, 'No reports folder',
            'Select a folder to list JUnit XML reports.');
        return;
    }
    if (state.reportsList.length === 0) {
        list.innerHTML = writeEmptyState(SEARCH_ICON, 'No reports found',
            'No JUnit XML reports under this folder.');
        return;
    }

    // Filter by the selected moment (date + time): show reports modified at or
    // after it. An invalid/empty value disables the filter.
    const filterTime = getReportFilterTime(state.reportDateFilter);
    const visible = Number.isNaN(filterTime)
        ? state.reportsList
        : state.reportsList.filter((report) => report.modifiedAt >= filterTime);
    if (visible.length === 0) {
        list.innerHTML = writeEmptyState(SEARCH_ICON, 'No reports in range',
            'No reports at or after the selected date & time. Clear the picker to see them all.');
        return;
    }

    list.innerHTML = '';
    visible.forEach((report) => list.appendChild(showReportItem(report)));
}

/**
 * Parses the reports filter value into an epoch-ms threshold.
 *
 * Behavior:
 * - Accepts "YYYY-MM-DD HH:MM" (the picker's format); a bare date defaults to 00:00.
 * - Returns NaN for an empty/unparseable value (i.e. no active filter).
 *
 * @param {string} value - The filter input value.
 * @returns {number} The local epoch milliseconds, or NaN when there's no filter.
 */
function getReportFilterTime(value) {
    const matches = /^(\d{4})-(\d{2})-(\d{2})(?:[ T](\d{2}):(\d{2}))?$/.exec((value || '').trim());
    if (!matches) {
        return NaN;
    }
    const [, year, month, day, hour, minute] = matches.map((part) => Number(part || 0));
    return new Date(year, month - 1, day, hour, minute, 0, 0).getTime();
}

/**
 * Sets the reports date filter from the date input.
 *
 * @returns {void}
 */
function setReportDateFilter() {
    state.reportDateFilter = elements['report-date-filter'].value;
    showApp();
}

/* ===== Allure Reports ===== */

/**
 * Returns the default Allure results folder for the current project.
 *
 * @returns {string} The "<rootdir>/.allure-results" path, or '' when unknown.
 */
function getDefaultAllureFolder() {
    // Same level as the auto reports folder (.reports), under the rootdir.
    const base = state.rootdir || state.folderPath;
    return base ? joinPath(base, '.allure-results') : '';
}

/**
 * Renders the Allure Reports section header (folder + Open button).
 *
 * @returns {void}
 */
function showAllure() {
    const folder = state.allureFolderPath || getDefaultAllureFolder();
    elements['allure-folder'].textContent = folder || 'No folder selected';
    elements['btn-select-allure-folder'].title = folder
        ? `Allure results folder: ${folder}`
        : 'No folder selected';
    elements['btn-open-allure'].disabled = !folder;

    elements['btn-allure-toggle'].classList.toggle('on', state.allureEnabled);
    elements['btn-allure-toggle'].setAttribute('aria-checked', state.allureEnabled ? 'true' : 'false');

    elements['btn-allure-browser-toggle'].classList.toggle('on', state.allureOpenInBrowser);
    elements['btn-allure-browser-toggle'].setAttribute('aria-checked', state.allureOpenInBrowser ? 'true' : 'false');
}

/**
 * Toggles whether pytest runs collect Allure results (--alluredir).
 *
 * @returns {void}
 */
function switchAllureMode() {
    state.allureEnabled = !state.allureEnabled;
    showApp();
}

/**
 * Toggles the Open target between the external browser and an in-app window.
 *
 * @returns {void}
 */
function switchAllureBrowserMode() {
    state.allureOpenInBrowser = !state.allureOpenInBrowser;
    showApp();
}

/**
 * Prompts for an Allure results folder and stores it.
 *
 * @returns {Promise<void>}
 */
async function selectAllureFolder() {
    const folder = await globalThis.g4.selectTestsFolder();
    if (!folder) {
        return;
    }
    state.allureFolderPath = folder;
    writeLog(`Allure results folder selected: ${folder}`, 'info');
    showApp();
}

/**
 * Generates the Allure report and opens it (in-app window or external browser).
 *
 * Behavior:
 * - Uses the chosen folder, else the default ".allure-results" under the rootdir.
 * - The "Open in browser" toggle picks the target; disables the button while
 *   starting and logs the result. (Allure needs Java on PATH.)
 *
 * @returns {Promise<void>}
 */
async function openAllure() {
    const folder = state.allureFolderPath || getDefaultAllureFolder();
    if (!folder) {
        writeLog('Select an Allure results folder first.', 'warn');
        return;
    }

    const inBrowser = state.allureOpenInBrowser;
    writeLog(`Opening Allure report from ${folder}${inBrowser ? ' in your browser' : ''}…`, 'info');
    elements['btn-open-allure'].disabled = true;
    const result = inBrowser
        ? await globalThis.allureBackend.serve(folder)
        : await globalThis.allureBackend.openInApp(folder);
    showAllure();   // restore the button's enabled state

    if (!result || result.error) {
        writeLog(`Allure open failed: ${(result?.error) || 'unknown error'}`, 'fail');
        return;
    }
    writeLog(inBrowser
        ? `Allure report serving${result.url ? ` at ${result.url}` : ''} — opening in your browser.`
        : 'Allure report opened in a new window.', 'info');
}

/**
 * Renders one repository row for a JUnit report (click to view).
 *
 * @param {object} report - The report summary { fileName, relativePath, tests, failures, errors, skipped, path }.
 * @returns {HTMLElement} The report row element.
 */
function showReportItem(report) {
    const item = document.createElement('div');
    item.className = 'repo-item';
    item.draggable = true;
    item.title = 'Drag onto the plan to rerun its tests, or click to view';

    const label = report.fileName.replace(/\.xml$/i, '');
    const failed = (report.failures || 0) + (report.errors || 0);
    const dateText = report.modifiedAt ? formatDateTime(new Date(report.modifiedAt)) : '';
    item.innerHTML =
        '<div class="repo-item-main">' +
        `<span class="repo-item-name">${label}</span>` +
        `<span class="repo-item-path">${report.relativePath}</span>` +
        (dateText ? `<span class="repo-item-date">${dateText}</span>` : '') +
        '</div>' +
        '<span class="report-stats">' +
        `<span>${report.tests} tests</span>` +
        (failed ? `<span class="fail">${failed} failed</span>` : '') +
        (report.skipped ? `<span class="skip">${report.skipped} skipped</span>` : '') +
        '</span>';

    item.addEventListener('dragstart', (event) => {
        runtime.dragPayload = { kind: 'report', path: report.path };
        event.dataTransfer.effectAllowed = 'copy';
        event.dataTransfer.setData('text/plain', report.path);
        item.classList.add('dragging');
    });
    item.addEventListener('dragend', () => {
        item.classList.remove('dragging');
        runtime.dragPayload = null;
        clearPlanDropMarkers();
    });
    item.addEventListener('click', () => openReport(report.path));
    return item;
}

/**
 * Parses JUnit XML into a structured result (via DOMParser — no XML dependency).
 *
 * @param {string} xml - The raw JUnit XML.
 * @returns {{cases: Array<object>, tally: object, time: number}|null} The parsed result, or null on parse error.
 */
function convertJUnitXml(xml) {
    const doc = new DOMParser().parseFromString(xml, 'application/xml');

    if (doc.querySelector('parsererror')) {
        return null;
    }

    const cases = [...doc.querySelectorAll('testcase')].map((node) => {
        const failure = node.querySelector('failure');
        const errorNode = node.querySelector('error');
        const skipped = node.querySelector('skipped');
        let status = 'passed';
        let message = '';

        if (failure) {
            status = 'failed';
            message = `${failure.getAttribute('message') || ''}\n${failure.textContent || ''}`;
        } else if (errorNode) {
            status = 'error';
            message = `${errorNode.getAttribute('message') || ''}\n${errorNode.textContent || ''}`;
        } else if (skipped) {
            status = 'skipped';
            message = skipped.getAttribute('message') || '';
        }

        return {
            name: node.getAttribute('name') || '(unnamed)',
            classname: node.getAttribute('classname') || '',
            time: node.getAttribute('time') || '',
            status,
            msg: message.trim()
        };
    });

    const tally = { passed: 0, failed: 0, error: 0, skipped: 0 };
    cases.forEach((testCase) => { tally[testCase.status] += 1; });
    let time = 0;

    doc.querySelectorAll('testsuite').forEach((suite) => {
        time += Number.parseFloat(suite.getAttribute('time') || '0') || 0;
    });

    return { cases, tally, time };
}

/**
 * Opens a report file: reads, parses, and shows it in the viewer.
 *
 * @param {string} filePath - The report file path.
 * @returns {Promise<void>}
 */
async function openReport(filePath) {
    const result = await globalThis.g4.readReportFile(filePath);
    if (!result || result.error) {
        writeLog(`Report open failed: ${(result?.error) || 'unknown error'}`, 'fail');
        return;
    }
    const parsed = convertJUnitXml(result.xml);
    if (!parsed) {
        writeLog('Report parse failed (invalid XML).', 'fail');
        return;
    }
    showReportViewer(filePath.split(/[\\/]/).pop(), parsed);
}

/**
 * Rebuilds a runnable pytest node id from a report case (no discovery needed).
 *
 * Behavior:
 * - JUnit only records a dotted `classname` plus the test `name`, so the file
 *   path and any class chain have to be recovered from convention: leading
 *   lowercase segments are the module/package path, and the first CapWords
 *   segment begins the class chain (standard pytest/PEP8 layout).
 * - Parametrized ids ride along inside `name` (e.g. "test_x[1]"), so they are
 *   preserved as-is.
 *
 * @param {object} testCase - A parsed report case ({ classname, name }).
 * @returns {string} The reconstructed node id (e.g. "a/b/test_x.py::Class::test_x").
 */
function convertReportCaseToTestId(testCase) {
    const segments = (testCase.classname || '').split('.').filter(Boolean);
    // The first CapWords segment marks where the module path ends and the class
    // chain begins; everything before it is the dotted module/package path.
    const classStart = segments.findIndex((segment) => /^[A-Z]/.test(segment));
    const moduleSegments = classStart === -1 ? segments : segments.slice(0, classStart);
    const classSegments = classStart === -1 ? [] : segments.slice(classStart);

    const filePart = moduleSegments.length > 0 ? `${moduleSegments.join('/')}.py` : '';
    const idTail = [...classSegments, testCase.name].join('::');
    if (!filePart) {
        return idTail;
    }
    return `${filePart}::${idTail}`;
}

/**
 * Maps a parsed report's cases into live plan rows for rerun (fresh uids).
 *
 * Behavior:
 * - Reconstructs each node id from the report alone; `file` is the id's path
 *   part. `line`/`marks` are unknown from a report, so they default empty.
 *
 * @param {Array<object>} cases - The parsed report cases.
 * @returns {Array<object>} The plan rows.
 */
function getPlanItemsFromReport(cases) {
    return cases.map((testCase) => {
        const testId = convertReportCaseToTestId(testCase);
        return {
            uid: runtime.nextUid++,
            testId,
            status: 'not-run',
            checked: true,
            name: testCase.name || testId,
            file: testId.split('::', 1)[0] || '',
            line: 0,
            marks: [],
            folder: state.folderPath,
            expression: state.expression
        };
    });
}

/**
 * Loads a report's tests into the plan for rerun (append or replace).
 *
 * Behavior:
 * - In reports-append mode, appends; otherwise replaces (confirming first when
 *   a plan already exists), mirroring the plans repository.
 *
 * @param {string} filePath - The report file path.
 * @returns {Promise<void>}
 */
async function loadReportIntoPlan(filePath) {
    const result = await globalThis.g4.readReportFile(filePath);
    if (!result || result.error) {
        writeLog(`Report load failed: ${(result?.error) || 'unknown error'}`, 'fail');
        return;
    }
    const parsed = convertJUnitXml(result.xml);
    if (!parsed) {
        writeLog('Report load failed (invalid XML).', 'fail');
        return;
    }
    const items = getPlanItemsFromReport(parsed.cases);
    if (items.length === 0) {
        writeLog('Report has no test cases to rerun.', 'warn');
        return;
    }

    const source = filePath.split(/[\\/]/).pop();
    if (state.reportsAppendMode) {
        state.plan.push(...items);
        writeLog(`Report tests appended: ${source} (+${items.length} items).`, 'info');
        showApp();
        return;
    }
    if (state.plan.length > 0) {
        const confirmed = await confirmDialog({
            title: 'Replace plan',
            message: `Replace the current plan with the tests from "${source}"?`,
            confirmLabel: 'Replace',
            cancelLabel: 'Cancel'
        });
        if (!confirmed) {
            return;
        }
    }
    state.plan = items;
    writeLog(`Report tests loaded: ${source} (${items.length} items).`, 'info');
    showApp();
}

/**
 * Renders the report viewer overlay (summary + per-case list).
 *
 * @param {string} name - The report file name.
 * @param {object} parsed - The parsed report ({ cases, tally, time }).
 * @returns {void}
 */
function showReportViewer(name, parsed) {
    elements['report-name'].textContent = name;
    const tally = parsed.tally;
    elements['report-summary'].innerHTML =
        `<span><strong>${parsed.cases.length}</strong>tests</span>` +
        `<span class="pass"><strong>${tally.passed}</strong>passed</span>` +
        `<span class="fail"><strong>${tally.failed + tally.error}</strong>failed</span>` +
        `<span class="skip"><strong>${tally.skipped}</strong>skipped</span>` +
        `<span><strong>${parsed.time.toFixed(2)}</strong>s</span>`;

    const cases = elements['report-cases'];
    cases.innerHTML = '';
    if (parsed.cases.length === 0) {
        cases.innerHTML = '<div class="report-empty">No test cases in this report.</div>';
    } else {
        parsed.cases.forEach((testCase) => cases.appendChild(showReportCase(testCase)));
    }
    elements['report-overlay'].hidden = false;
    document.addEventListener('keydown', closeReportOnEscape);
}

/**
 * Renders one report case row (name, time, status badge, class, message).
 *
 * @param {object} testCase - The parsed test case.
 * @returns {HTMLElement} The case row element.
 */
function showReportCase(testCase) {
    const row = document.createElement('div');
    row.className = 'report-case';

    const top = document.createElement('div');
    top.className = 'report-case-top';
    const name = document.createElement('span');
    name.className = 'report-case-name';
    name.textContent = testCase.name;
    name.title = testCase.classname ? `${testCase.classname}.${testCase.name}` : testCase.name;
    const time = document.createElement('span');
    time.className = 'report-case-time';
    time.textContent = testCase.time ? `${testCase.time}s` : '';
    const badge = document.createElement('span');
    const badgeStatus = testCase.status === 'error' ? 'failed' : testCase.status;
    badge.className = `badge badge-${badgeStatus}`;
    badge.textContent = testCase.status === 'error' ? 'Error' : getStatusLabel(testCase.status);
    top.append(name, time, badge);
    row.appendChild(top);

    if (testCase.classname) {
        const classNode = document.createElement('span');
        classNode.className = 'report-case-class';
        classNode.textContent = testCase.classname;
        row.appendChild(classNode);
    }
    if (testCase.msg) {
        const messageNode = document.createElement('pre');
        messageNode.className = 'report-case-msg';
        messageNode.textContent = testCase.msg;
        row.appendChild(messageNode);
    }
    return row;
}

/**
 * Closes the report viewer overlay.
 *
 * @returns {void}
 */
function closeReportViewer() {
    elements['report-overlay'].hidden = true;
    document.removeEventListener('keydown', closeReportOnEscape);
}

/**
 * Closes the report viewer on the Escape key.
 *
 * @param {KeyboardEvent} event - The keyboard event.
 * @returns {void}
 */
function closeReportOnEscape(event) {
    if (event.key === 'Escape') {
        closeReportViewer();
    }
}

/* ===== Accordion (right-column sections) ===== */

/**
 * Toggles an accordion section's collapsed state.
 *
 * @param {string} id - The section id ('plans' | 'reports' | 'allure').
 * @returns {void}
 */
function switchSection(id) {
    if (state.collapsedSections.has(id)) {
        state.collapsedSections.delete(id);
    } else {
        state.collapsedSections.add(id);
    }
    showAccordion();
    requestSave();
}

/**
 * Expands the Reports accordion section so a fresh report is visible.
 *
 * Behavior:
 * - Does nothing when the right repository column is hidden (never forces a
 *   hidden column open) or when the section is already open (leaves the layout
 *   untouched).
 *
 * @returns {void}
 */
function openReportsSection() {
    // Only expand within a visible panel; don't reveal a column the user hid.
    if (!state.showRepo) {
        return;
    }
    // Already open → leave the layout exactly as the user has it.
    if (!state.collapsedSections.has('reports')) {
        return;
    }
    state.collapsedSections.delete('reports');
    showAccordion();
    requestSave();
}

/**
 * Reflects collapsed state on the accordion sections and re-lays them out.
 *
 * @returns {void}
 */
function showAccordion() {
    // Reflect each section's collapsed state.
    ACC_SECTIONS.forEach((id) => {
        elements[`acc-${id}`].classList.toggle('collapsed', state.collapsedSections.has(id));
    });
    // A sash is usable only when both of its DOM neighbors are open.
    const isOpen = (id) => !state.collapsedSections.has(id);
    elements['acc-resizer-1'].classList.toggle('visible', isOpen('plans') && isOpen('reports'));
    elements['acc-resizer-2'].classList.toggle('visible', isOpen('reports') && isOpen('allure'));
    updateAccordionLayout();
}

// The accordion sections, top-to-bottom (matches the DOM order).
const ACC_SECTIONS = ['plans', 'reports', 'allure'];

// Size the accordion sections to share the fixed panel height (VSCode model):
// collapsed → header only; open sections split the rest by their weights.
const ACC_HEADER = 46;     // .acc-header flex-basis
const ACC_MIN_OPEN = 120;  // content-safe min for an expanded section (rest scrolls)

/**
 * Sizes the accordion sections to share the fixed panel height.
 *
 * Behavior:
 * - No-op when the panel is hidden/zero-height.
 * - Collapsed sections take a header's worth; open sections split the remaining
 *   height proportionally to their weights, each kept at a content-safe minimum.
 *
 * @returns {void}
 */
function updateAccordionLayout() {
    const panelHeight = elements['repo'].clientHeight;
    if (panelHeight <= 0) {
        return;                       // panel hidden/zero-height → skip
    }
    const openIds = ACC_SECTIONS.filter((id) => !state.collapsedSections.has(id));
    const collapsedCount = ACC_SECTIONS.length - openIds.length;
    const available = panelHeight - collapsedCount * ACC_HEADER;

    // Default every section to a header; open sections grow below.
    const heights = {};
    ACC_SECTIONS.forEach((id) => { heights[id] = ACC_HEADER; });

    if (openIds.length === 1) {
        heights[openIds[0]] = available;
    } else if (openIds.length > 1) {
        const minEach = Math.min(ACC_MIN_OPEN, available / openIds.length);
        const weights = openIds.map((id) => Math.max(0.0001, state.accordionSizes[id] || 1));
        const weightSum = weights.reduce((sum, weight) => sum + weight, 0);

        // Proportional share; if any falls below the floor, carve the floor out
        // first and share only the remainder (keeps every open section usable).
        let shares = weights.map((weight) => (weight / weightSum) * available);
        if (shares.some((height) => height < minEach)) {
            const remaining = available - minEach * openIds.length;
            shares = weights.map((weight) => minEach + (weight / weightSum) * remaining);
        }
        openIds.forEach((id, index) => { heights[id] = shares[index]; });
    }

    ACC_SECTIONS.forEach((id) => { elements[`acc-${id}`].style.flexBasis = `${heights[id]}px`; });
}

/**
 * Returns the plan index where a drop at the given Y coordinate should land.
 *
 * @param {number} clientY - The pointer's Y coordinate.
 * @returns {number} The target index (0..rows.length).
 */
function getPlanDropIndex(clientY) {
    const rows = [...elements['plan-list'].querySelectorAll('.plan-row')];
    for (let index = 0; index < rows.length; index++) {
        const rect = rows[index].getBoundingClientRect();
        if (clientY < rect.top + rect.height / 2) {
            return index;
        }
    }
    return rows.length;
}

/**
 * Clears all plan drop indicators.
 *
 * @returns {void}
 */
function clearPlanDropMarkers() {
    elements['plan-list'].classList.remove('drag-over');
    elements['plan-list'].querySelectorAll('.plan-row')
        .forEach((row) => row.classList.remove('drop-before', 'drop-after'));
}

/**
 * Shows the drop indicator as the pointer drags over the plan.
 *
 * @param {DragEvent} event - The dragover event.
 * @returns {void}
 */
function showPlanDropMarker(event) {
    if (!runtime.dragPayload) {
        return;
    }
    event.preventDefault();
    elements['plan-list'].classList.add('drag-over');

    // A dropped plan file / scheduled run / report loads a whole plan — no row markers.
    if (runtime.dragPayload.kind === 'planFile' || runtime.dragPayload.kind === 'schedulePlan'
        || runtime.dragPayload.kind === 'report') {
        event.dataTransfer.dropEffect = 'copy';
        return;
    }

    event.dataTransfer.dropEffect = runtime.dragPayload.kind === 'plan' ? 'move' : 'copy';
    const rows = [...elements['plan-list'].querySelectorAll('.plan-row')];
    rows.forEach((row) => row.classList.remove('drop-before', 'drop-after'));
    const index = getPlanDropIndex(event.clientY);
    if (rows.length) {
        if (index < rows.length) {
            rows[index].classList.add('drop-before');
        } else {
            rows.at(-1).classList.add('drop-after');
        }
    }
}

/**
 * Handles a drop on the plan: load a file/schedule, reorder, or add tests.
 *
 * @param {DragEvent} event - The drop event.
 * @returns {void}
 */
function addDroppedTests(event) {
    if (!runtime.dragPayload) {
        return;
    }
    event.preventDefault();
    const payload = runtime.dragPayload;
    runtime.dragPayload = null;
    clearPlanDropMarkers();

    if (payload.kind === 'planFile') {
        loadPlanFromRepo(payload.path);
    } else if (payload.kind === 'report') {
        loadReportIntoPlan(payload.path);
    } else if (payload.kind === 'schedulePlan') {
        loadSchedulePlan(payload.plan, payload.label, payload.testParallel);
    } else if (payload.kind === 'plan') {
        movePlanItem(payload.uid, getPlanDropIndex(event.clientY));
    } else if (payload.kind === 'tests') {
        addTestsToPlan(payload.ids, getPlanDropIndex(event.clientY));
    }
}

/**
 * Loads a scheduled run's snapshot into the plan, warning before replacing.
 *
 * @param {Array<object>} plan - The scheduled run's plan items.
 * @param {string} label - The run label (used in logs).
 * @param {boolean} testParallel - Whether the run's tests run in parallel.
 * @returns {Promise<void>}
 */
async function loadSchedulePlan(plan, label, testParallel) {
    if (state.plan.length > 0) {
        const confirmed = await confirmDialog({
            title: 'Replace plan',
            message: 'Loading this scheduled run will replace your current plan. ' +
                'Consider saving it first (File ▸ Save Plan). Replace now?',
            confirmLabel: 'Replace',
            cancelLabel: 'Cancel'
        });
        if (!confirmed) {
            return;
        }
    }
    setLoadedPlan(
        { type: 'g4-pytest-plan', items: plan, parallel: !!testParallel },
        label || 'scheduled run'
    );
}

/**
 * Reflects an on/off state on a switch-style toggle button.
 *
 * @param {HTMLElement} button - The toggle button.
 * @param {boolean} isOn - Whether the switch is on.
 * @returns {void}
 */
function setSwitch(button, isOn) {
    button.classList.toggle('on', isOn);
    button.setAttribute('aria-checked', isOn ? 'true' : 'false');
}

/**
 * Renders the scheduled-runs list and the Parallel Runs toggle.
 *
 * @returns {void}
 */
function showSchedules() {
    // Schedule-level toggle only ("Parallel Runs").
    setSwitch(elements['btn-parallel-toggle'], state.parallelMode);

    const list = elements['schedule-list'];
    list.innerHTML = '';
    [...state.scheduledRuns]
        .sort((left, right) => left.runAt - right.runAt)
        .forEach((schedule) => list.appendChild(showScheduleItem(schedule)));
}

/**
 * Renders one scheduled-run row (editable label, meta, cancel, drag-to-load).
 *
 * @param {object} schedule - The scheduled run.
 * @returns {HTMLElement} The schedule row element.
 */
function showScheduleItem(schedule) {
    const item = document.createElement('div');
    item.className = 'schedule-item';
    item.draggable = true;
    item.title = 'Drag onto the plan to load this run';

    const meta = `${formatDateTime(schedule.runAt)} · ${schedule.plan.length} items`;
    item.innerHTML =
        '<div class="schedule-main">' +
        '<input class="schedule-label" type="text" placeholder="Label (optional)" />' +
        `<span class="schedule-meta">${meta}</span>` +
        '</div>' +
        '<button type="button" class="schedule-cancel" title="Cancel">&times;</button>';

    const labelInput = item.querySelector('.schedule-label');
    labelInput.value = schedule.label;
    labelInput.addEventListener('input', () => {
        schedule.label = labelInput.value;
        requestSave();
    });
    // Don't start a drag when interacting with the label field.
    labelInput.addEventListener('mousedown', (event) => event.stopPropagation());
    labelInput.draggable = false;

    item.querySelector('.schedule-cancel').addEventListener('click', () => removeSchedule(schedule.id));

    item.addEventListener('dragstart', (event) => {
        runtime.dragPayload = {
            kind: 'schedulePlan',
            plan: schedule.plan,
            label: schedule.label,
            testParallel: !!schedule.testParallel
        };
        event.dataTransfer.effectAllowed = 'copy';
        event.dataTransfer.setData('text/plain', schedule.label || 'schedule');
        item.classList.add('dragging');
    });
    item.addEventListener('dragend', () => {
        item.classList.remove('dragging');
        runtime.dragPayload = null;
        clearPlanDropMarkers();
    });

    return item;
}

/**
 * Returns the checked plan items.
 *
 * @returns {Array<object>} The checked items.
 */
function getCheckedPlanItems() {
    return state.plan.filter((item) => item.checked);
}

/**
 * Updates the enabled/disabled state of the action buttons.
 *
 * @returns {void}
 */
function showButtons() {
    const running = state.status === 'running';
    const hasFolder = !!state.folderPath;
    const hasChecked = getCheckedPlanItems().length > 0;
    const validFuture = testFutureDateTime(elements['input-schedule'].value);
    const scheduleFull = state.scheduledRuns.length >= MAX_SCHEDULES;

    elements['btn-discover'].disabled = !hasFolder || !state.interpreter || state.interpreterScanning || running;
    elements['btn-run'].disabled = !hasChecked || running;
    elements['btn-clear-plan'].disabled = state.plan.length === 0 || running;
    elements['btn-export-plan'].disabled = state.plan.length === 0;
    elements['btn-save-plan-repo'].disabled = state.plan.length === 0;
    elements['btn-clear-tree'].disabled = state.tests.length === 0 || running;
    elements['btn-schedule'].disabled = !hasFolder || !hasChecked || !validFuture || scheduleFull;
    elements['btn-stop'].disabled = runtime.activeRunIds.size === 0;
}

/* ===== Date helpers ===== */

/**
 * Tests whether a date-time string is a valid future time.
 *
 * @param {string} value - The date-time string.
 * @returns {boolean} True when it parses to a time after now.
 */
function testFutureDateTime(value) {
    if (!value) {
        return false;
    }
    const time = new Date(value).getTime();
    return Number.isFinite(time) && time > Date.now();
}

/**
 * Formats a date as "YYYY-MM-DD HH:MM" in local time.
 *
 * @param {Date} date - The date to format.
 * @returns {string} The formatted local date-time.
 */
function formatDateTime(date) {
    const pad = (value) => String(value).padStart(2, '0');
    return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ` +
        `${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

/* ===== Status mutation on plan rows ===== */

/**
 * Sets a plan item's status by uid (no-op when the row is gone).
 *
 * @param {number} uid - The plan item's uid.
 * @param {string} status - The new status.
 * @returns {void}
 */
function setPlanStatus(uid, status) {
    const item = state.plan.find((candidate) => candidate.uid === uid);
    if (item) {
        item.status = status;
    }
}

/**
 * Scrolls the plan list so the given row (if present) is visible.
 *
 * @param {number} uid - The plan item's uid.
 * @returns {void}
 */
function showPlanRowInView(uid) {
    const row = elements['plan-list'].querySelector(`.plan-row[data-uid="${uid}"]`);
    if (row) {
        row.scrollIntoView({ block: 'nearest' });
    }
}

/* ===== Actions ===== */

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
        writeLog(`Interpreter: ${interpreter.name} (${interpreter.path}) — ${getInterpreterStatusText(interpreter)}`,
            interpreter.pytest ? 'info' : 'warn');
    } else {
        writeLog('No Python interpreter found for this folder — choose one via Browse…', 'warn');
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

    // The plan is independent of discovery — leave it untouched. Only reset the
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
    return 'failed'; // 'error' (or anything unexpected) → failed badge
}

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
 * Returns the directory portion of a file path (handles both separators).
 *
 * @param {string} filePath - The file path.
 * @returns {string} The path with its trailing "/name" (or "\name") removed.
 */
function getDirectoryName(filePath) {
    // Strip the final separator and everything after it.
    return filePath.replace(/[\\/][^\\/]*$/, '');
}

/**
 * Runs a set of plan items with real pytest, updating rows live from streamed events.
 *
 * Behavior:
 * - Maps each node id to the plan rows referencing it (duplicates share a verdict);
 *   runs the unique ids. Rows go queued → running (on start) → outcome (on result).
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
    const labelText = label ? ': ' + label : '';
    const tag = scheduled ? ` (scheduled${labelText})` : '';
    const runId = runtime.nextUid++;

    // Map each node id to the plan rows (uids) that reference it (handles duplicates).
    const uidsByTestId = new Map();
    items.forEach((item) => {
        const list = uidsByTestId.get(item.testId) || [];
        list.push(item.uid);
        uidsByTestId.set(item.testId, list);
    });
    const uniqueIds = [...uidsByTestId.keys()];
    const applyToRows = (testId, status) =>
        (uidsByTestId.get(testId) || []).forEach((uid) => setPlanStatus(uid, status));

    // Reset to queued and register the run so Stop can cancel it.
    items.forEach((item) => setPlanStatus(item.uid, 'queued'));
    runtime.activeRunIds.add(runId);
    showApp();
    showButtons();

    writeLog(`Starting pytest run${tag}…`, 'info');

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
 * Cancels every active pytest run (Stop button).
 *
 * @returns {void}
 */
function stopRuns() {
    if (runtime.activeRunIds.size === 0) {
        return;
    }
    writeLog('Stopping run(s)…', 'warn');
    runtime.activeRunIds.forEach((runId) => testClient.stopRun(runId));
}

/* ===== Run manager: tracks concurrency, status, and the queue ===== */

/**
 * Runs a set of items, tracking concurrency and chaining the queue.
 *
 * Behavior:
 * - Increments the active-run count, runs the plan, then (when the last run ends)
 *   sets the final status and starts the next queued run, if any.
 *
 * @param {Array<object>} items - The run items [{ uid, testId }].
 * @param {object} [options] - Run options forwarded to invokePlanRun.
 * @returns {Promise<void>}
 */
async function startRun(items, options = {}) {
    if (!items.length) {
        return;
    }
    if (runtime.activeRuns === 0) {
        runtime.runFailed = false;
    }
    runtime.activeRuns += 1;
    setStatus('running');
    showApp();

    const failed = await invokePlanRun(items, options);
    runtime.runFailed = runtime.runFailed || failed;
    runtime.activeRuns -= 1;

    if (runtime.activeRuns === 0) {
        setStatus(runtime.runFailed ? 'failed' : updateIdleStatus(true));
        // Non-parallel: kick off the next queued run, if any.
        const next = runtime.scheduledQueue.shift();
        if (next) {
            startRun(next.items, next.options);
        }
    }
    showApp();
}

/**
 * Starts a due scheduled run now, or queues it when a run is in progress.
 *
 * @param {Array<object>} items - The run items.
 * @param {object} options - Run options (label/parallel/scheduled).
 * @returns {void}
 */
function startScheduledRun(items, options) {
    if (state.parallelMode || runtime.activeRuns === 0) {
        startRun(items, options);
    } else {
        runtime.scheduledQueue.push({ items, options });
        writeLog(`Run queued (busy): ${options.label || 'scheduled run'}`, 'warn');
    }
}

/**
 * Computes the idle status (scheduled > ready > idle) and optionally applies it.
 *
 * @param {boolean} [returnOnly] - When true, returns the status without applying it.
 * @returns {string} The resolved status.
 */
function updateIdleStatus(returnOnly = false) {
    let status;
    if (runtime.activeRuns > 0) {
        status = 'running';
    } else if (state.scheduledRuns.length > 0) {
        status = 'scheduled';
    } else {
        status = state.tests.length ? 'ready' : 'idle';
    }
    if (!returnOnly) {
        setStatus(status);
    }
    return status;
}

/**
 * Runs the currently-checked plan rows now.
 *
 * @returns {void}
 */
function startCheckedPlan() {
    // Snapshot uid + testId of currently-checked rows (live run updates by uid).
    const items = getCheckedPlanItems().map((item) => ({ uid: item.uid, testId: item.testId }));
    startRun(items, { parallel: state.planParallel });
}

/* ===== Scheduling (up to 5, cancelable) ===== */
const MAX_SCHEDULES = 5;

/**
 * Builds a portable, reloadable snapshot of the currently-checked plan.
 *
 * @returns {Array<object>} The snapshot items.
 */
function copyCheckedPlan() {
    return getCheckedPlanItems().map((item) => ({
        testId: item.testId,
        name: item.name || '',
        file: item.file || '',
        line: item.line || 0,
        marks: Array.isArray(item.marks) ? item.marks : [],
        checked: true,
        folder: item.folder || '',
        expression: item.expression || ''
    }));
}

/**
 * Turns a stored plan snapshot into run items (throwaway uids; live rows untouched).
 *
 * @param {Array<object>} plan - The snapshot items.
 * @returns {Array<object>} The run items [{ uid, testId }].
 */
function copyRunItems(plan) {
    return plan.map((item) => ({ uid: runtime.nextUid++, testId: item.testId }));
}

/**
 * Creates a scheduled run from the schedule input + currently-checked plan.
 *
 * Behavior:
 * - No-op when the time isn't in the future, the plan is empty, or the cap is reached.
 *
 * @returns {void}
 */
function addScheduledRun() {
    const value = elements['input-schedule'].value;
    const plan = copyCheckedPlan();
    if (!testFutureDateTime(value) || plan.length === 0 ||
        state.scheduledRuns.length >= MAX_SCHEDULES) {
        return;
    }
    const schedule = {
        id: runtime.nextUid++,
        runAt: new Date(value),
        label: '',
        plan,
        testParallel: state.planParallel,   // capture the plan's test-parallelism
        timerId: null
    };
    registerSchedule(schedule);
    state.scheduledRuns.push(schedule);
    updateIdleStatus();
    writeLog(`Scheduled run created for ${formatDateTime(schedule.runAt)} (${plan.length} items).`, 'warn');
    showApp();
}

/**
 * Arms (or re-arms) a schedule's timer; past-due schedules are not armed.
 *
 * @param {object} schedule - The schedule to arm.
 * @returns {boolean} True when a future timer was set.
 */
function registerSchedule(schedule) {
    const delayMs = schedule.runAt.getTime() - Date.now();
    if (delayMs <= 0) {
        return false;
    }
    schedule.timerId = setTimeout(() => invokeSchedule(schedule.id), delayMs);
    return true;
}

/**
 * Fires a due schedule: removes it, then dispatches its run.
 *
 * @param {number} id - The schedule id.
 * @returns {void}
 */
function invokeSchedule(id) {
    const schedule = state.scheduledRuns.find((entry) => entry.id === id);
    if (!schedule) {
        return;
    }
    state.scheduledRuns = state.scheduledRuns.filter((entry) => entry.id !== id);
    writeLog(`Scheduled time reached: ${schedule.label || formatDateTime(schedule.runAt)}`, 'warn');
    showApp();
    startScheduledRun(copyRunItems(schedule.plan), {
        scheduled: true,
        label: schedule.label,
        parallel: !!schedule.testParallel
    });
}

/**
 * Cancels and removes a scheduled run.
 *
 * @param {number} id - The schedule id.
 * @returns {void}
 */
function removeSchedule(id) {
    const schedule = state.scheduledRuns.find((entry) => entry.id === id);
    if (schedule?.timerId) {
        clearTimeout(schedule.timerId);
    }
    state.scheduledRuns = state.scheduledRuns.filter((entry) => entry.id !== id);
    if (runtime.activeRuns === 0) {
        updateIdleStatus();
    }
    writeLog('Scheduled run canceled.', 'muted');
    showApp();
}

/**
 * Toggles schedule-level parallelism (overlap due runs).
 *
 * @returns {void}
 */
function switchParallelRuns() {
    state.parallelMode = !state.parallelMode;
    showApp();
}

/**
 * Toggles plan-level parallelism (tests within a run).
 *
 * @returns {void}
 */
function switchParallelTests() {
    state.planParallel = !state.planParallel;
    showApp();
}

/**
 * Re-arms persisted schedules on launch; drops any that became past-due.
 *
 * @param {Array<object>} saved - The persisted scheduled runs.
 * @returns {void}
 */
function loadSchedules(saved) {
    state.scheduledRuns = [];
    if (!Array.isArray(saved)) {
        return;
    }
    let dropped = 0;
    saved.slice(0, MAX_SCHEDULES).forEach((entry) => {
        const runAt = new Date(entry.runAt);
        if (!Number.isFinite(runAt.getTime())) {
            return;
        }
        if (typeof entry.id === 'number' && entry.id >= runtime.nextUid) {
            runtime.nextUid = entry.id + 1;
        }
        const schedule = {
            id: typeof entry.id === 'number' ? entry.id : runtime.nextUid++,
            runAt,
            label: entry.label || '',
            plan: Array.isArray(entry.plan) ? entry.plan : [],
            testParallel: !!entry.testParallel,
            timerId: null
        };
        if (registerSchedule(schedule)) {
            state.scheduledRuns.push(schedule);
        } else {
            dropped += 1;
        }
    });
    if (dropped) {
        writeLog(`${dropped} past-due scheduled run(s) dropped.`, 'warn');
    }
}

/* ===== Misc ===== */

/**
 * Clamps a number to the inclusive [min, max] range.
 *
 * @param {number} value - The value to clamp.
 * @param {number} min - The lower bound.
 * @param {number} max - The upper bound.
 * @returns {number} The clamped value.
 */
function limitNumber(value, min, max) {
    return Math.max(min, Math.min(max, value));
}

/* ===== Resizable panels ===== */
const SIDEBAR_BOUNDS = { min: 270, max: 460 };
const REPO_BOUNDS = { min: 250, max: 460 };
const COLLAPSE_OVERSHOOT = 40;   // drag this far past min to collapse the panel
// Content-safe floor for each Tree/Plan pane (keeps plan row from breaking).
const SPLIT_PX_FLOOR = 340;      // never below this, even if 1/3 is smaller
const DRAWER_MIN = 120;
const STATUSBAR_H = 34;

/**
 * Applies the body grid columns and panel collapse/edge-handle state.
 *
 * Behavior:
 * - Hidden side panels collapse to 0 tracks (kept as grid items so column
 *   mapping never shifts); re-enforces the split floor and re-fits the accordion.
 *
 * @returns {void}
 */
function updateBodyGrid() {
    // Hidden side panels collapse their width and resizer to 0 tracks (kept as
    // grid items so column mapping never shifts); a .collapsed class hides the
    // panel's border/padding so nothing peeks through.
    const sidebarTrack = state.showSidebar ? `${runtime.uiSidebarW}px 5px` : '0px 0px';
    const repoTrack = state.showRepo ? `5px ${runtime.uiRepoW}px` : '0px 0px';
    document.querySelector('.body').style.gridTemplateColumns = `${sidebarTrack} 1fr ${repoTrack}`;
    elements['sidebar'].classList.toggle('collapsed', !state.showSidebar);
    elements['repo'].classList.toggle('collapsed', !state.showRepo);
    // Edge handles appear only while their panel is collapsed.
    if (elements['edge-sidebar']) {
        elements['edge-sidebar'].classList.toggle('visible', !state.showSidebar);
    }
    if (elements['edge-repo']) {
        elements['edge-repo'].classList.toggle('visible', !state.showRepo);
    }
    // The split-area width just changed → re-enforce the Tree/Plan 1/3 minimum.
    updateSplitGrid();
    // Showing/hiding panels or the drawer changes the repo's height → re-fit sections.
    updateAccordionLayout();
}

// Smallest Tree+Plan area that still fits both panes at the floor.
const MAIN_MIN = 2 * SPLIT_PX_FLOOR + 5;   // 5 = pane divider

/**
 * Returns the body container's current width.
 *
 * @returns {number} The width in pixels.
 */
function getBodyWidth() {
    return document.querySelector('.body').clientWidth;
}

/**
 * Returns the widest the sidebar may be while keeping Tree+Plan >= MAIN_MIN.
 *
 * @returns {number} The max sidebar width.
 */
function getSidebarMax() {
    const repoFixed = state.showRepo ? runtime.uiRepoW + 5 : 0;
    return Math.min(SIDEBAR_BOUNDS.max, getBodyWidth() - MAIN_MIN - repoFixed - 5);
}

/**
 * Returns the widest the repo panel may be while keeping Tree+Plan >= MAIN_MIN.
 *
 * @returns {number} The max repo width.
 */
function getRepoMax() {
    const sidebarFixed = state.showSidebar ? runtime.uiSidebarW + 5 : 0;
    return Math.min(REPO_BOUNDS.max, getBodyWidth() - MAIN_MIN - sidebarFixed - 5);
}

/**
 * Live sidebar resize; collapses the panel when dragged past min by the overshoot.
 *
 * @param {number} pointerX - The pointer's X coordinate (the panel's right edge).
 * @returns {void}
 */
function resizeSidebar(pointerX) {
    if (pointerX < SIDEBAR_BOUNDS.min - COLLAPSE_OVERSHOOT) {
        state.showSidebar = false;
    } else {
        state.showSidebar = true;
        runtime.uiSidebarW = limitNumber(pointerX, SIDEBAR_BOUNDS.min, Math.max(SIDEBAR_BOUNDS.min, getSidebarMax()));
    }
    updateBodyGrid();
    showLayoutToggles();
}

/**
 * Live repo resize; collapses the panel when dragged past min by the overshoot.
 *
 * @param {number} pointerX - The pointer's X coordinate.
 * @returns {void}
 */
function resizeRepo(pointerX) {
    const width = window.innerWidth - pointerX;
    if (width < REPO_BOUNDS.min - COLLAPSE_OVERSHOOT) {
        state.showRepo = false;
    } else {
        state.showRepo = true;
        runtime.uiRepoW = limitNumber(width, REPO_BOUNDS.min, Math.max(REPO_BOUNDS.min, getRepoMax()));
    }
    updateBodyGrid();
    showLayoutToggles();
}

/**
 * On window resize, shrinks the side panels if they'd push the area below MAIN_MIN.
 *
 * @returns {void}
 */
function limitPanelsToArea() {
    let changed = false;
    if (state.showSidebar) {
        const maximum = Math.max(SIDEBAR_BOUNDS.min, getSidebarMax());
        if (runtime.uiSidebarW > maximum) {
            runtime.uiSidebarW = maximum;
            changed = true;
        }
    }
    if (state.showRepo) {
        const maximum = Math.max(REPO_BOUNDS.min, getRepoMax());
        if (runtime.uiRepoW > maximum) {
            runtime.uiRepoW = maximum;
            changed = true;
        }
    }
    if (changed) {
        updateBodyGrid();
    }
}

/**
 * Live console-drawer resize; collapses it when dragged past min by the overshoot.
 *
 * @param {number} pointerY - The pointer's Y coordinate.
 * @returns {void}
 */
function resizeDrawer(pointerY) {
    const drawerBottom = window.innerHeight - STATUSBAR_H;
    const maxHeight = Math.round(window.innerHeight * 0.85);   // allow a tall console
    const height = drawerBottom - pointerY;
    if (height < DRAWER_MIN - COLLAPSE_OVERSHOOT) {
        state.consoleOpen = false;
    } else {
        state.consoleOpen = true;
        runtime.consoleHeightPx = limitNumber(height, DRAWER_MIN, maxHeight);
        elements['console-drawer'].style.height = `${runtime.consoleHeightPx}px`;
    }
    showConsoleState();
}

/**
 * Toggles the sidebar's visibility.
 *
 * @returns {void}
 */
function switchSidebar() {
    state.showSidebar = !state.showSidebar;
    updateBodyGrid();
    showLayoutToggles();
    requestSave();
}

/**
 * Toggles the repo panel's visibility.
 *
 * @returns {void}
 */
function switchRepo() {
    state.showRepo = !state.showRepo;
    updateBodyGrid();
    showLayoutToggles();
    requestSave();
}

/**
 * Reflects the sidebar/repo visibility on their status-bar toggle buttons.
 *
 * @returns {void}
 */
function showLayoutToggles() {
    elements['toggle-sidebar'].classList.toggle('active', state.showSidebar);
    elements['toggle-repo'].classList.toggle('active', state.showRepo);
    // The console (bottom) button's active state is driven by showConsoleState.
}

/**
 * Applies the Tree|Plan split, keeping each pane >= 1/3 of the area (and floor).
 *
 * Behavior:
 * - Only enforced once the divider has been dragged; the un-dragged default keeps
 *   the CSS even 1fr/1fr split.
 *
 * @returns {void}
 */
function updateSplitGrid() {
    const split = document.querySelector('.main-split');
    if (!split || runtime.uiSplitTreeW <= 0) {
        return;
    }

    const width = split.clientWidth;
    if (!width) {
        return;
    }
    const min = Math.max(SPLIT_PX_FLOOR, Math.round(width / 3));
    const max = width - min - 5;     // 5 = divider track
    if (max < min) {                 // area too small to honor both mins
        split.style.gridTemplateColumns = '1fr 5px 1fr';
        return;
    }
    runtime.uiSplitTreeW = limitNumber(runtime.uiSplitTreeW, min, max);
    split.style.gridTemplateColumns = `${runtime.uiSplitTreeW}px 5px 1fr`;
}

/**
 * Makes a resizer element draggable, invoking onMove during the drag.
 *
 * @param {HTMLElement} resizer - The drag handle.
 * @param {Function} onMove - Called with each mousemove event.
 * @returns {void}
 */
function enableDraggable(resizer, onMove) {
    resizer.addEventListener('mousedown', (event) => {
        event.preventDefault();
        resizer.classList.add('dragging');
        document.body.style.userSelect = 'none';

        const move = (moveEvent) => onMove(moveEvent);
        const stop = () => {
            resizer.classList.remove('dragging');
            document.body.style.userSelect = '';
            document.removeEventListener('mousemove', move);
            document.removeEventListener('mouseup', stop);
            requestSave();
        };
        document.addEventListener('mousemove', move);
        document.addEventListener('mouseup', stop);
    });
}

/**
 * Wires an accordion sash to resize its two neighboring sections.
 *
 * Behavior:
 * - Drags transfer height between the section above and the one below, keeping
 *   their combined weight constant so every other section stays put.
 * - Each neighbor is clamped to a content-safe minimum.
 *
 * @param {HTMLElement} resizer - The sash element.
 * @param {string} aboveId - The section id above the sash.
 * @param {string} belowId - The section id below the sash.
 * @returns {void}
 */
function enableAccordionSash(resizer, aboveId, belowId) {
    enableDraggable(resizer, (event) => {
        const aboveRect = elements[`acc-${aboveId}`].getBoundingClientRect();
        const belowRect = elements[`acc-${belowId}`].getBoundingClientRect();
        const combinedHeight = aboveRect.height + belowRect.height;
        if (combinedHeight <= 0) {
            return;
        }

        // The two neighbors share a fixed pixel span; move the boundary within it.
        const openCount = ACC_SECTIONS.filter((id) => !state.collapsedSections.has(id)).length;
        const minEach = Math.min(ACC_MIN_OPEN, combinedHeight / 2, elements['repo'].clientHeight / openCount);
        const newAbove = limitNumber(event.clientY - aboveRect.top, minEach, combinedHeight - minEach);

        // Re-split the pair's combined weight by the new ratio (others unchanged).
        const combinedWeight = (state.accordionSizes[aboveId] || 1) + (state.accordionSizes[belowId] || 1);
        state.accordionSizes[aboveId] = combinedWeight * (newAbove / combinedHeight);
        state.accordionSizes[belowId] = combinedWeight - state.accordionSizes[aboveId];
        updateAccordionLayout();
    });
}

/**
 * Wires an edge handle: a click reopens to the previous size; a drag resizes live.
 *
 * @param {HTMLElement} handle - The edge handle element.
 * @param {Function} onMove - Called with each move event while dragging.
 * @param {Function} onReopen - Called on a pure click (no drag).
 * @returns {void}
 */
function enableEdgeHandle(handle, onMove, onReopen) {
    handle.addEventListener('mousedown', (event) => {
        event.preventDefault();
        document.body.style.userSelect = 'none';
        const start = { x: event.clientX, y: event.clientY };
        let moved = false;

        const move = (moveEvent) => {
            if (!moved && (Math.abs(moveEvent.clientX - start.x) > 3 || Math.abs(moveEvent.clientY - start.y) > 3)) {
                moved = true;
            }
            if (moved) {
                onMove(moveEvent);
            }
        };
        const stop = () => {
            document.body.style.userSelect = '';
            document.removeEventListener('mousemove', move);
            document.removeEventListener('mouseup', stop);
            if (!moved) {
                onReopen();   // pure click → reopen to the previous size
            }
            requestSave();
        };
        document.addEventListener('mousemove', move);
        document.addEventListener('mouseup', stop);
    });
}

/**
 * Wires all resizers, edge handles, and the window-resize fit-up.
 *
 * @returns {void}
 */
function registerResizers() {
    // Horizontal: sidebar width (collapses if dragged past min). clientX = right edge.
    enableDraggable(elements['resizer-left'], (event) => resizeSidebar(event.clientX));

    // Horizontal: repository width (collapses if dragged past min). Hugs right edge.
    enableDraggable(elements['resizer-right'], (event) => resizeRepo(event.clientX));

    enableEdgeHandle(elements['edge-sidebar'], (event) => resizeSidebar(event.clientX),
        () => { state.showSidebar = true; updateBodyGrid(); showLayoutToggles(); });
    enableEdgeHandle(elements['edge-repo'], (event) => resizeRepo(event.clientX),
        () => { state.showRepo = true; updateBodyGrid(); showLayoutToggles(); });
    enableEdgeHandle(elements['edge-console'], (event) => resizeDrawer(event.clientY),
        () => { state.consoleOpen = true; showConsoleState(); });

    // Vertical: drawer height (collapses the console if dragged past min).
    enableDraggable(elements['drawer-resizer'], (event) => resizeDrawer(event.clientY));

    // Horizontal: Tree | Plan split. Raw width from the split's left edge;
    // updateSplitGrid() clamps it to the 1/3-of-area (and px-floor) minimum.
    const split = document.querySelector('.main-split');
    enableDraggable(elements['pane-resizer'], (event) => {
        runtime.uiSplitTreeW = event.clientX - split.getBoundingClientRect().left;
        updateSplitGrid();
    });

    // Vertical: accordion sashes. Each transfers height between its two neighbors
    // (the rest stay put); the weights drive updateAccordionLayout() and persist.
    enableAccordionSash(elements['acc-resizer-1'], 'plans', 'reports');
    enableAccordionSash(elements['acc-resizer-2'], 'reports', 'allure');

    // On window resize: keep side panels from squeezing the area, then re-clamp split.
    window.addEventListener('resize', () => {
        limitPanelsToArea();
        updateSplitGrid();
        updateAccordionLayout();
    });
}

/* ===== Persistence ===== */

/**
 * Creates the persisted session snapshot (folders, flags, plan, schedules, UI sizes).
 *
 * @returns {object} The serializable session state.
 */
function newStateSnapshot() {
    return {
        version: 1,
        folderPath: state.folderPath,
        expression: state.expression,
        interpreterPath: state.interpreter?.path,
        repoFolderPath: state.repoFolderPath,
        reportsFolderPath: state.reportsFolderPath,
        allureFolderPath: state.allureFolderPath,
        allureEnabled: state.allureEnabled,
        allureOpenInBrowser: state.allureOpenInBrowser,
        appendMode: state.appendMode,
        reportsAppendMode: state.reportsAppendMode,
        parallelMode: state.parallelMode,
        planParallel: state.planParallel,
        collapsedSections: [...state.collapsedSections],
        accordionSizes: state.accordionSizes,
        filterText: state.filterText,
        selectedMarks: [...state.selectedMarks],
        scheduledRuns: state.scheduledRuns.map((schedule) => ({
            id: schedule.id,
            runAt: schedule.runAt.toISOString(),
            label: schedule.label,
            plan: schedule.plan,
            testParallel: !!schedule.testParallel
        })),
        plan: state.plan.map((item) => ({
            testId: item.testId,
            name: item.name || '',
            file: item.file || '',
            line: item.line || 0,
            marks: Array.isArray(item.marks) ? item.marks : [],
            checked: !!item.checked,
            folder: item.folder || '',
            expression: item.expression || ''
        })),
        ui: {
            sidebarW: runtime.uiSidebarW,
            repoW: runtime.uiRepoW,
            splitTreeW: runtime.uiSplitTreeW,
            consoleOpen: state.consoleOpen,
            consoleHeight: runtime.consoleHeightPx,
            showSidebar: state.showSidebar,
            showRepo: state.showRepo,
            collapsedNodes: [...state.collapsedNodes]
        }
    };
}

/**
 * Applies persisted UI sizes (panel widths, split, console height).
 *
 * @param {object} ui - The persisted ui block.
 * @returns {void}
 */
function setUiSizes(ui) {
    if (!ui) {
        return;
    }
    if (ui.sidebarW) {
        runtime.uiSidebarW = ui.sidebarW;
    }
    if (ui.repoW) {
        runtime.uiRepoW = ui.repoW;
    }
    updateBodyGrid();
    if (ui.splitTreeW) {
        runtime.uiSplitTreeW = ui.splitTreeW;
        updateSplitGrid();
    }
    if (ui.consoleHeight) {
        runtime.consoleHeightPx = ui.consoleHeight;
        elements['console-drawer'].style.height = `${runtime.consoleHeightPx}px`;
    }
}

/**
 * Saves the session snapshot immediately (cancelling any pending debounce).
 *
 * @returns {void}
 */
function saveSession() {
    clearTimeout(runtime.saveTimer);
    runtime.saveTimer = null;
    globalThis.g4.saveState(newStateSnapshot());
}

/**
 * Requests a debounced session save (no-op until the initial restore finishes).
 *
 * @returns {void}
 */
function requestSave() {
    if (!runtime.ready) {
        return;
    }
    clearTimeout(runtime.saveTimer);
    runtime.saveTimer = setTimeout(saveSession, 500);
}

/**
 * Loads the persisted session and re-applies it, then auto-repopulates folders.
 *
 * @returns {Promise<void>}
 */
async function restoreSession() {
    let saved = null;
    try {
        const result = await globalThis.g4.loadState();
        saved = result?.state;
    } catch { /* fall through to defaults */ }

    if (!saved) {
        setStatus('idle');
        showApp();
        writeLog('G4 Test Wright ready. Select a tests folder to begin.', 'muted');
        return;
    }

    const ui = saved.ui || {};
    state.folderPath = saved.folderPath || '';
    state.expression = saved.expression || '';
    state.repoFolderPath = saved.repoFolderPath || '';
    state.reportsFolderPath = saved.reportsFolderPath || '';
    state.allureFolderPath = saved.allureFolderPath || '';
    state.allureEnabled = saved.allureEnabled !== false;   // default on
    state.allureOpenInBrowser = !!saved.allureOpenInBrowser;   // default off (in-app)
    state.appendMode = !!saved.appendMode;
    state.reportsAppendMode = !!saved.reportsAppendMode;
    state.parallelMode = !!saved.parallelMode;
    state.planParallel = !!saved.planParallel;
    state.collapsedSections = new Set(Array.isArray(saved.collapsedSections) ? saved.collapsedSections : []);
    // Saves that predate the Allure section (no accordionSizes) default it collapsed.
    if (!saved.accordionSizes) {
        state.collapsedSections.add('allure');
    }
    // Restore the open-section weights; migrate an older single split ratio.
    if (saved.accordionSizes && typeof saved.accordionSizes === 'object') {
        state.accordionSizes = {
            plans: saved.accordionSizes.plans || 1,
            reports: saved.accordionSizes.reports || 1,
            allure: saved.accordionSizes.allure || 1
        };
    } else if (typeof saved.accordionSplit === 'number') {
        state.accordionSizes = { plans: saved.accordionSplit, reports: 1 - saved.accordionSplit, allure: 1 };
    }
    state.filterText = saved.filterText || '';
    state.selectedMarks = new Set(Array.isArray(saved.selectedMarks) ? saved.selectedMarks : []);
    state.collapsedNodes = new Set(Array.isArray(ui.collapsedNodes) ? ui.collapsedNodes : []);
    state.consoleOpen = !!ui.consoleOpen;
    state.showSidebar = ui.showSidebar !== false;   // default visible
    state.showRepo = ui.showRepo !== false;
    loadSchedules(saved.scheduledRuns);
    state.plan = getPlanItemsFromFile({
        type: 'g4-pytest-plan',
        items: Array.isArray(saved.plan) ? saved.plan : []
    }) || [];

    elements['input-expression'].value = state.expression;
    elements['input-filter'].value = state.filterText;
    setUiSizes(ui);

    setStatus('idle');
    showApp();
    writeLog('Previous session restored.', 'muted');

    // Automatically repopulate from the saved folders — no prompt.
    // startDiscovery() clears plan/marks/collapsed, so snapshot and re-apply them.
    const keep = {
        marks: new Set(state.selectedMarks),
        collapsed: new Set(state.collapsedNodes),
        plan: state.plan,
        filter: state.filterText
    };
    if (state.folderPath) {
        await updateInterpreters(saved.interpreterPath);   // reselect the saved interpreter first
        await startDiscovery();
        state.selectedMarks = keep.marks;
        state.collapsedNodes = keep.collapsed;
        state.plan = keep.plan;
        state.filterText = keep.filter;
        elements['input-filter'].value = keep.filter;
    }
    if (state.repoFolderPath) {
        await updateRepo();
    }
    if (state.reportsFolderPath) {
        await updateReports();
    }
    if (runtime.activeRuns === 0) {
        updateIdleStatus();
    }
    showApp();
}

/* ===== Event wiring ===== */

/**
 * Wires every DOM event listener for the app's controls.
 *
 * @returns {void}
 */
function registerEvents() {
    elements['btn-select-folder'].addEventListener('click', selectFolder);
    elements['btn-discover'].addEventListener('click', startDiscovery);
    elements['btn-run'].addEventListener('click', startCheckedPlan);
    elements['btn-stop'].addEventListener('click', stopRuns);
    elements['btn-import-plan'].addEventListener('click', loadPlan);
    elements['btn-export-plan'].addEventListener('click', savePlan);
    elements['btn-save-plan-repo'].addEventListener('click', savePlanToRepo);
    elements['btn-schedule'].addEventListener('click', addScheduledRun);
    elements['btn-select-plans-folder'].addEventListener('click', selectPlansFolder);
    elements['btn-refresh-plans'].addEventListener('click', updateRepo);
    elements['btn-append-toggle'].addEventListener('click', switchAppendMode);
    elements['btn-reports-append-toggle'].addEventListener('click', switchReportsAppendMode);
    elements['btn-select-reports-folder'].addEventListener('click', selectReportsFolder);
    elements['btn-refresh-reports'].addEventListener('click', updateReports);
    elements['report-date-filter'].addEventListener('input', setReportDateFilter);

    // Accordion headers + report viewer.
    elements['acc-plans'].querySelector('.acc-header').addEventListener('click', () => switchSection('plans'));
    elements['acc-reports'].querySelector('.acc-header').addEventListener('click', () => switchSection('reports'));
    elements['acc-allure'].querySelector('.acc-header').addEventListener('click', () => switchSection('allure'));
    elements['btn-select-allure-folder'].addEventListener('click', selectAllureFolder);
    elements['btn-allure-toggle'].addEventListener('click', switchAllureMode);
    elements['btn-allure-browser-toggle'].addEventListener('click', switchAllureBrowserMode);
    elements['btn-open-allure'].addEventListener('click', openAllure);
    elements['report-close'].addEventListener('click', closeReportViewer);
    elements['report-overlay'].addEventListener('mousedown', (event) => {
        if (event.target === elements['report-overlay']) {
            closeReportViewer();
        }
    });
    elements['btn-parallel-toggle'].addEventListener('click', switchParallelRuns);
    elements['btn-parallel-plan'].addEventListener('click', switchParallelTests);
    elements['btn-clear-plan'].addEventListener('click', clearPlan);
    elements['btn-clear-tree'].addEventListener('click', clearTree);
    elements['btn-clear-console'].addEventListener('click', clearConsole);
    elements['btn-copy-console'].addEventListener('click', copyConsole);
    elements['console-toggle'].addEventListener('click', switchConsole);
    elements['toggle-sidebar'].addEventListener('click', switchSidebar);
    elements['toggle-repo'].addEventListener('click', switchRepo);

    // Plan drop target.
    elements['plan-list'].addEventListener('dragover', showPlanDropMarker);
    elements['plan-list'].addEventListener('drop', addDroppedTests);
    elements['plan-list'].addEventListener('dragleave', (event) => {
        // Only clear when the pointer actually leaves the list bounds.
        if (!elements['plan-list'].contains(event.relatedTarget)) {
            clearPlanDropMarkers();
        }
    });

    elements['input-filter'].addEventListener('input', (event) => {
        state.filterText = event.target.value;
        showApp();
    });

    // Interpreter picker.
    elements['interp-trigger'].addEventListener('click', switchInterpreterPanel);
    elements['interp-browse'].addEventListener('click', addCustomInterpreter);

    // Mark-filter dropdown.
    elements['mark-trigger'].addEventListener('click', switchMarkPanel);
    elements['mark-search'].addEventListener('input', (event) => {
        state.markSearch = event.target.value;
        showMarkOptions();
    });
    elements['mark-select-all'].addEventListener('click', () => {
        getPanelMarks().forEach((mark) => state.selectedMarks.add(mark));
        showApp();
    });
    elements['mark-clear'].addEventListener('click', () => {
        state.selectedMarks.clear();
        showApp();
    });

    // Schedule button validity depends on the datetime input.
    elements['input-schedule'].addEventListener('input', showButtons);
}

/* ===== Boot ===== */

/**
 * Boots the renderer: caches elements, wires events/resizers, restores the session.
 *
 * @returns {Promise<void>}
 */
async function initializeApp() {
    getElements();
    registerEvents();
    registerResizers();
    newDateTimePicker(elements['input-schedule'], { onChange: showButtons });
    newDateTimePicker(elements['report-date-filter'], { allowPast: true });
    try {
        runtime.cpuCount = await testClient.getCpuCount();
    } catch { /* keep default */ }

    // File-menu actions (Save Plan / Load Plan).
    globalThis.g4.onMenuAction((action) => {
        if (action === 'savePlan') {
            savePlan();
        } else if (action === 'loadPlan') {
            loadPlan();
        }
    });

    await restoreSession();        // restores defaults or the persisted session
    limitPanelsToArea();           // correct any restored width that breaks the area floor
    runtime.ready = true;          // enable autosave only after restore
    globalThis.addEventListener('beforeunload', saveSession);
}

document.addEventListener('DOMContentLoaded', initializeApp);
