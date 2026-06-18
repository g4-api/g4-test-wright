'use strict';

/*
 * Renderer persistence: session snapshot, restore, and debounced autosave.
 */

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

    // Automatically repopulate from the saved folders - no prompt.
    // startDiscovery() clears plan/marks/collapsed, so snapshot and re-apply them.
    const keep = {
        marks: new Set(state.selectedMarks),
        collapsed: new Set(state.collapsedNodes),
        plan: state.plan,
        filter: state.filterText
    };

    // reselect the saved interpreter first
    if (state.folderPath) {
        await updateInterpreters(saved.interpreterPath);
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
