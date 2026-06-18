'use strict';

/*
 * Renderer plan files: save/load, JSON model, and the plans repository.
 */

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
