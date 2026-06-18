'use strict';

/*
 * Renderer plan: list rows, drag-and-drop, status, counts, and run buttons.
 */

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
        readPlanFromRepo(payload.path);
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
            'from the plan. This action cannot be undone - consider saving the plan first ' +
            '(File > Save Plan).',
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
 * Returns the checked plan items.
 *
 * @returns {Array<object>} The checked items.
 */
function getCheckedPlanItems() {
    return state.plan.filter((item) => item.checked);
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
 * Renders the plan list (or its empty drop-zone) and the Parallel Tests toggle.
 *
 * @returns {void}
 */
function showPlan() {
    // Plan-level toggle only ("Parallel Tests").
    switches.parallelTests.set(state.planParallel);

    const list = elements['plan-list'];
    list.innerHTML = '';

    // Empty plan: show a drop zone with instructions.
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

    // A dropped plan file / scheduled run / report loads a whole plan - no row markers.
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

    // Combined tooltip: full name + full path (set via property - no escaping).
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
