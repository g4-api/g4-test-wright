'use strict';

/*
 * Renderer plan files: save/load, JSON model, and the plans repository.
 */

const PLAN_FILE_TYPE = 'g4-pytest-plan';
const PLAN_FILE_VERSION = 1;
const PLAN_JSON_EXTENSION_PATTERN = /\.json$/i;
const PLAN_NAME_FORBIDDEN_CHARACTER_PATTERN = /[\\/:*?"<>|]/g;
const PATH_SEPARATOR_PATTERN = /[\\/]/;
const TIMESTAMP_FILE_SEPARATOR_PATTERN = /[:.]/g;

/**
 * Appends a loaded file's items to the end of the current plan.
 *
 * @param {object} plan - The parsed plan file.
 * @param {string} source - A label for the source (path/name) used in logs.
 * @returns {void}
 *
 * @remarks
 * Uses explicit renderer state because appending a plan owns the live plan rows,
 * log output, and app refresh side effects for this panel.
 */
function addLoadedPlan(plan, source) {
    const items = getPlanItemsFromFile(plan);

    if (!items) {
        writeLog('Load failed: not a valid G4 plan file.', 'fail');
        return;
    }

    // Append restored rows after validation so invalid files cannot mutate the current plan.
    state.plan.push(...items);

    // Report the append result before repainting controls that depend on plan length.
    writeLog(`Plan appended: ${source} (+${items.length} items).`, 'info');
    showApp();
}

/**
 * Builds the default plan file name (no extension).
 *
 * @returns {string} A name like "g4-plan-2026-06-16T14-30-05-123Z".
 *
 * @remarks
 * Uses compute-only behavior except for reading the current clock because callers
 * only need a portable file-name stem.
 */
function getDefaultPlanName() {
    // Same convention + timestamp format as report files (g4-run-<stamp>).
    return `g4-plan-${new Date().toISOString().replace(TIMESTAMP_FILE_SEPARATOR_PATTERN, '-')}`;
}

/**
 * Maps a plan file's items into live plan rows (fresh uids, embedded metadata).
 *
 * @param {object} plan - The parsed plan file.
 * @returns {Array<object>|null} The plan rows, or null when the file is invalid.
 *
 * @remarks
 * Uses explicit renderer runtime state because restored rows must receive fresh
 * unique ids owned by the active renderer session.
 */
function getPlanItemsFromFile(plan) {
    // Validate the persisted model before assigning live renderer ids to rows.
    const isValidPlanFile = Boolean(
        plan &&
        plan.type === PLAN_FILE_TYPE &&
        Array.isArray(plan.items)
    );

    if (!isValidPlanFile) {
        return null;
    }

    // Create fresh live rows so loaded files cannot reuse stale renderer session ids.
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
 * Creates a rich, portable snapshot of the current plan + context.
 *
 * @returns {object} The serializable g4-pytest-plan object.
 *
 * @remarks
 * Uses explicit renderer state because the saved model combines the current plan
 * rows with surrounding folder, expression, and parallel-run context.
 */
function newPlanJson() {
    // Capture the current plan and surrounding execution context in the portable file model.
    return {
        type: PLAN_FILE_TYPE,
        version: PLAN_FILE_VERSION,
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
 * Imports a plan from a JSON file via the native dialog (replace mode).
 *
 * Behavior:
 * - Confirms before discarding a non-empty plan (Replace/Cancel), then replaces.
 *   (Dragging a plan from the repository is the append-aware path; import always
 *   replaces.)
 *
 * @returns {Promise<void>}
 *
 * @remarks
 * Uses explicit renderer and preload context because this flow coordinates a
 * native file dialog, confirmation UI, log output, and live plan replacement.
 */
async function readPlan() {
    // Ask the main process for a plan file before changing renderer state.
    const result = await globalThis.g4.loadPlan();
    const isLoadPlanCanceled = !result || result.canceled;

    if (isLoadPlanCanceled) {
        writeLog('Load plan canceled.', 'muted');
        return;
    }

    if (result.error) {
        writeLog(`Load failed: ${result.error}`, 'fail');
        return;
    }

    // Importing replaces the current plan, so confirm first when one exists.
    if (state.plan.length > 0) {
        const source = result.filePath.split(PATH_SEPARATOR_PATTERN).pop();
        const isConfirmed = await confirmDialog({
            title: 'Replace plan',
            message: `Replace the current plan with "${source}"?`,
            confirmLabel: 'Replace',
            cancelLabel: 'Cancel'
        });

        if (!isConfirmed) {
            writeLog('Import plan canceled.', 'muted');
            return;
        }
    }

    // Replace the current plan only after validation and user confirmation pass.
    setLoadedPlan(result.plan, result.filePath);
}

/**
 * Reads a plan file from the repository and loads it (append or replace).
 *
 * Behavior:
 * - In append mode, appends; otherwise replaces (confirming first when a plan exists).
 *
 * @param {string} filePath - The plan file path.
 * @returns {Promise<void>}
 *
 * @remarks
 * Uses explicit renderer and preload context because repository reads can append
 * or replace the live plan depending on the current UI mode.
 */
async function readPlanFromRepo(filePath) {
    // Read the selected repository file before deciding whether to append or replace.
    const result = await globalThis.g4.readPlanFile(filePath);
    const isReadPlanFailed = !result || Boolean(result.error);

    if (isReadPlanFailed) {
        const errorMessage = result?.error || 'unknown error';
        writeLog(`Load failed: ${errorMessage}`, 'fail');
        return;
    }

    const source = filePath.split(PATH_SEPARATOR_PATTERN).pop();

    if (state.appendMode) {
        addLoadedPlan(result.plan, source);
        return;
    }

    // Repository replace mode mirrors import behavior by protecting non-empty plans.
    if (state.plan.length > 0) {
        const isConfirmed = await confirmDialog({
            title: 'Replace plan',
            message: `Replace the current plan with "${source}"?`,
            confirmLabel: 'Replace',
            cancelLabel: 'Cancel'
        });

        if (!isConfirmed) {
            return;
        }
    }

    setLoadedPlan(result.plan, source);
}

/**
 * Saves the current plan to a JSON file via the native dialog.
 *
 * @returns {Promise<void>}
 *
 * @remarks
 * Uses explicit renderer and preload context because saving delegates to the main
 * process and reports the selected file path back into the UI log.
 */
async function savePlan() {
    // Snapshot the current plan before opening the save dialog.
    const planJson = newPlanJson();
    const result = await globalThis.g4.savePlan(planJson, `${getDefaultPlanName()}.json`);
    const isSavePlanCanceled = !result || result.canceled;

    if (isSavePlanCanceled) {
        writeLog('Save plan canceled.', 'muted');
        return;
    }

    writeLog(`Plan saved: ${result.filePath} (${planJson.items.length} items).`, 'info');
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
 *
 * @remarks
 * Uses explicit renderer and preload context because the save location depends on
 * UI state and the write is delegated through the main process bridge.
 */
async function savePlanToRepo() {
    if (state.plan.length === 0) {
        writeLog('Nothing to save - the plan is empty.', 'warn');
        return;
    }

    // Resolve the repository folder from the selected plans folder or the active tests root.
    const baseFolder = state.rootdir || state.folderPath;
    let repositoryFolder = state.repoFolderPath;

    if (!repositoryFolder && baseFolder) {
        repositoryFolder = joinPath(baseFolder, '.repositories');
    }

    if (!repositoryFolder) {
        writeLog('Select a tests folder or a plans-repository folder first.', 'warn');
        return;
    }

    // Prompt for the repository file name after the target folder is known.
    const planName = await promptDialog({
        title: 'Save plan to repository',
        message: `Saving into ${repositoryFolder}`,
        defaultValue: getDefaultPlanName(),
        confirmLabel: 'Save'
    });

    if (planName === null) {
        writeLog('Save to repository canceled.', 'muted');
        return;
    }

    // Sanitize the name and ensure a .json extension.
    let fileName = planName.replace(PLAN_NAME_FORBIDDEN_CHARACTER_PATTERN, '_');

    if (!PLAN_JSON_EXTENSION_PATTERN.test(fileName)) {
        fileName += '.json';
    }

    // Delegate the actual write to the main process so packaged filesystem rules stay centralized.
    const result = await globalThis.g4.savePlanToFolder(newPlanJson(), repositoryFolder, fileName);
    const isSavePlanToRepoFailed = !result || Boolean(result.error);

    if (isSavePlanToRepoFailed) {
        const errorMessage = result?.error || 'unknown error';
        writeLog(`Save to repository failed: ${errorMessage}`, 'fail');
        return;
    }

    writeLog(`Plan saved to repository: ${result.filePath} (${state.plan.length} items).`, 'info');
}

/**
 * Prompts for a plans folder and lists its plan files.
 *
 * @returns {Promise<void>}
 *
 * @remarks
 * Uses explicit renderer and preload context because the selected folder becomes
 * shared UI state and immediately drives a repository refresh.
 */
async function selectPlansFolder() {
    // Use the existing folder picker bridge so repository selection follows tests-folder permissions.
    const folder = await globalThis.g4.selectTestsFolder();

    if (!folder) {
        return;
    }

    // Store the selected folder before refreshing so the repository panel reads one source of truth.
    state.repoFolderPath = folder;
    writeLog(`Plans folder selected: ${folder}`, 'info');
    await updateRepo();
}

/**
 * Replaces the plan with a loaded file's contents (lenient restore).
 *
 * @param {object} plan - The parsed plan file.
 * @param {string} source - A label for the source (path/name) used in logs.
 * @returns {void}
 *
 * @remarks
 * Uses explicit renderer state because replacing a plan owns the live plan rows,
 * plan-level execution mode, log output, and app refresh side effects.
 */
function setLoadedPlan(plan, source) {
    const items = getPlanItemsFromFile(plan);

    if (!items) {
        writeLog('Load failed: not a valid G4 plan file.', 'fail');
        return;
    }

    // Replace plan state in one stage so the UI cannot show mixed old and new plan data.
    state.plan = items;
    state.planParallel = !!plan.parallel;

    // Report the successful replacement before refreshing dependent controls.
    writeLog(`Plan loaded: ${source} (${items.length} items).`, 'info');
    showApp();
}

/**
 * Renders the Test Plans Repository (folder header, controls, and list).
 *
 * @returns {void}
 *
 * @remarks
 * Uses explicit renderer state and DOM context because repository rendering owns
 * panel text, controls, append-mode switch state, and row elements.
 */
function showRepo() {
    // Update repository header controls from the current folder selection.
    const repositoryFolderText = state.repoFolderPath || 'No folder selected';
    const repositoryFolderTitle = state.repoFolderPath
        ? `Plans folder: ${state.repoFolderPath}`
        : 'No folder selected';

    elements['repo-folder'].textContent = repositoryFolderText;
    elements['btn-select-plans-folder'].title = repositoryFolderTitle;
    elements['btn-refresh-plans'].disabled = !state.repoFolderPath;

    // Keep the append-mode switch synchronized before rendering list content.
    switches.append.set(state.appendMode);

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

    // Render repository rows with DOM nodes so plan names remain plain text.
    list.innerHTML = '';
    state.repoPlans.forEach((plan) => list.appendChild(showRepoItem(plan)));
}

/**
 * Renders one repository row for a saved plan (draggable / double-click to load).
 *
 * @param {object} plan - The plan summary { fileName, relativePath, itemCount, path }.
 * @returns {HTMLElement} The repository row element.
 *
 * @remarks
 * Uses explicit DOM context because each row owns drag payload setup, cleanup,
 * and double-click loading behavior for a single repository plan.
 */
function showRepoItem(plan) {
    const item = document.createElement('div');

    const onDragEnd = () => {
        // Clear drag state and visual markers when the drag gesture finishes anywhere.
        item.classList.remove('dragging');
        runtime.dragPayload = null;
        clearPlanDropMarkers();
    };

    const onDragStart = (event) => {
        // Store the payload at drag start so the plan drop zone can append this file later.
        runtime.dragPayload = { kind: 'planFile', path: plan.path };
        event.dataTransfer.effectAllowed = 'copy';
        event.dataTransfer.setData('text/plain', plan.path);
        item.classList.add('dragging');
    };

    const onPlanDoubleClick = () => {
        // Double-click uses the same repository loading flow as a dropped plan file.
        readPlanFromRepo(plan.path);
    };

    item.className = 'repo-item';
    item.draggable = true;
    item.title = 'Drag onto the plan, or double-click, to load';

    // Build row content with text nodes to avoid interpreting repository file names as markup.
    const mainContainer = document.createElement('div');
    mainContainer.className = 'repo-item-main';

    const labelText = plan.fileName.replace(PLAN_JSON_EXTENSION_PATTERN, '');
    const nameElement = document.createElement('span');
    nameElement.className = 'repo-item-name';
    nameElement.textContent = labelText;

    const pathElement = document.createElement('span');
    pathElement.className = 'repo-item-path';
    pathElement.textContent = plan.relativePath;

    const countElement = document.createElement('span');
    countElement.className = 'repo-item-count';
    countElement.textContent = String(plan.itemCount);

    mainContainer.appendChild(nameElement);
    mainContainer.appendChild(pathElement);
    item.appendChild(mainContainer);
    item.appendChild(countElement);

    // Wire row gestures after DOM construction so the handlers close over the final item element.
    item.addEventListener('dragstart', onDragStart);

    item.addEventListener('dragend', onDragEnd);

    item.addEventListener('dblclick', onPlanDoubleClick);

    return item;
}

/**
 * Re-scans the plans folder and refreshes the repository list.
 *
 * @returns {Promise<void>}
 *
 * @remarks
 * Uses explicit renderer and preload context because the scan result mutates the
 * repository list state and then refreshes the app.
 */
async function updateRepo() {
    if (!state.repoFolderPath) {
        return;
    }

    // Ask the main process to scan the selected folder for valid plan files.
    const result = await globalThis.g4.listPlans(state.repoFolderPath);
    const repositoryPlans = result?.plans;

    // Replace the list with a valid scan result, or clear it when scanning fails.
    state.repoPlans = Array.isArray(repositoryPlans)
        ? repositoryPlans
        : [];

    if (result?.error) {
        writeLog(`Plans scan error: ${result.error}`, 'warn');
    }

    // Report the latest repository count before repainting the dependent panel.
    writeLog(`${state.repoPlans.length} plan(s) found in repository.`, 'muted');
    showApp();
}
