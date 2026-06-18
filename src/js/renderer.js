'use strict';

/*
 * Renderer orchestrator + machine state: shared state, status, showApp, run manager, events, boot.
 */

/* Single source of truth */
const state = {
    folderPath: '',
    rootdir: '',                     // pytest rootdir from the last discovery (runs execute from here)
    expression: '',
    interpreters: [],                // discovered [{ path, name, source, version, pytest, distance }]
    interpreter: null,               // chosen interpreter object (drives discovery)
    interpreterScanning: false,      // interpreter scan in progress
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

// Toggle-switch component instances, created in registerEvents() and synced by show* via .set().
const switches = {};

// Dropdown component instances (interpreter picker + mark filter), created in registerEvents().
let interpreterPicker = null;
let markFilter = null;

// Console drawer component instance (log output + copy/clear), created in registerEvents().
let consoleDrawer = null;

// Accordion component instance (right-column sections), created in registerEvents().
let accordion = null;

const UNMARKED = 'unmarked';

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
        "input-expression",
        "btn-discover",
        "input-filter",
        "mark-trigger",
        "mark-trigger-label",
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
            readPlan();
        }
    });

    await restoreSession();        // restores defaults or the persisted session
    limitPanelsToArea();           // correct any restored width that breaks the area floor
    runtime.ready = true;          // enable autosave only after restore
    globalThis.addEventListener('beforeunload', saveSession);
}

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
    elements['btn-import-plan'].addEventListener('click', readPlan);
    elements['btn-export-plan'].addEventListener('click', savePlan);
    elements['btn-save-plan-repo'].addEventListener('click', savePlanToRepo);
    elements['btn-schedule'].addEventListener('click', addScheduledRun);
    elements['btn-select-plans-folder'].addEventListener('click', selectPlansFolder);
    elements['btn-refresh-plans'].addEventListener('click', updateRepo);
    switches.append = newToggleSwitch(elements['btn-append-toggle'], { onChange: (on) => { state.appendMode = on; showApp(); } });
    switches.reportsAppend = newToggleSwitch(elements['btn-reports-append-toggle'], { onChange: (on) => { state.reportsAppendMode = on; showApp(); } });
    elements['btn-select-reports-folder'].addEventListener('click', selectReportsFolder);
    elements['btn-refresh-reports'].addEventListener('click', updateReports);
    elements['report-date-filter'].addEventListener('input', setReportDateFilter);

    // Accordion headers + report viewer.
    accordion = newAccordion({
        container: elements['repo'],
        sections: [
            { id: 'plans', element: elements['acc-plans'], header: elements['acc-plans'].querySelector('.acc-header') },
            { id: 'reports', element: elements['acc-reports'], header: elements['acc-reports'].querySelector('.acc-header') },
            { id: 'allure', element: elements['acc-allure'], header: elements['acc-allure'].querySelector('.acc-header') }
        ],
        sashes: [
            { element: elements['acc-resizer-1'], above: 'plans', below: 'reports' },
            { element: elements['acc-resizer-2'], above: 'reports', below: 'allure' }
        ],
        isCollapsed: (id) => state.collapsedSections.has(id),
        getWeight: (id) => state.accordionSizes[id],
        setWeight: (id, weight) => { state.accordionSizes[id] = weight; },
        onToggle: switchSection,
        onChange: requestSave
    });
    elements['btn-select-allure-folder'].addEventListener('click', selectAllureFolder);
    switches.allure = newToggleSwitch(elements['btn-allure-toggle'], { onChange: (on) => { state.allureEnabled = on; showApp(); } });
    switches.allureBrowser = newToggleSwitch(elements['btn-allure-browser-toggle'], { onChange: (on) => { state.allureOpenInBrowser = on; showApp(); } });
    elements['btn-open-allure'].addEventListener('click', openAllure);
    elements['report-close'].addEventListener('click', closeReportViewer);
    elements['report-overlay'].addEventListener('mousedown', (event) => {
        if (event.target === elements['report-overlay']) {
            closeReportViewer();
        }
    });
    switches.parallelRuns = newToggleSwitch(elements['btn-parallel-toggle'], { onChange: (on) => { state.parallelMode = on; showApp(); } });
    switches.parallelTests = newToggleSwitch(elements['btn-parallel-plan'], { onChange: (on) => { state.planParallel = on; showApp(); } });
    elements['btn-clear-plan'].addEventListener('click', clearPlan);
    elements['btn-clear-tree'].addEventListener('click', clearTree);
    consoleDrawer = newConsoleDrawer(elements['console-drawer']);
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

    // Interpreter picker + mark filter components (own their panels + dropdown mechanics).
    interpreterPicker = newInterpreterPicker(elements['interp-trigger'], {
        labelElement: elements['interp-trigger-label'],
        onSelect: selectInterpreter,
        onBrowse: addCustomInterpreter
    });

    markFilter = newMarkFilter(elements['mark-trigger'], {
        labelElement: elements['mark-trigger-label'],
        repositionTargets: [elements['sidebar']].filter(Boolean),
        getItems: getMarkItems,
        onToggle: toggleMark,
        onSelectAll: (marks) => {
            marks.forEach((mark) => state.selectedMarks.add(mark));
            showApp();
        },
        onClear: () => {
            state.selectedMarks.clear();
            showApp();
        }
    });

    // Schedule button validity depends on the datetime input.
    elements['input-schedule'].addEventListener('input', showButtons);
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
    markFilter?.refresh();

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
 * Runs the currently-checked plan rows now.
 *
 * @returns {void}
 */
function startCheckedPlan() {
    // Snapshot uid + testId of currently-checked rows (live run updates by uid).
    const items = getCheckedPlanItems().map((item) => ({ uid: item.uid, testId: item.testId }));
    startRun(items, { parallel: state.planParallel });
}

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
 * Cancels every active pytest run (Stop button).
 *
 * @returns {void}
 */
function stopRuns() {
    if (runtime.activeRunIds.size === 0) {
        return;
    }

    writeLog('Stopping run(s)...', 'warn');
    runtime.activeRunIds.forEach((runId) => testClient.stopRun(runId));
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

document.addEventListener('DOMContentLoaded', initializeApp);
