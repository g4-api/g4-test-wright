'use strict';

/*
 * Renderer scheduling: timed runs (up to 5), queueing toggles, restore.
 */

const MAX_SCHEDULES = 5;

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
    const isDateFuture = testFutureDateTime(value);
    const isPlanEmpty = plan.length === 0;
    const isScheduleFull = state.scheduledRuns.length >= MAX_SCHEDULES;

    if (!isDateFuture || isPlanEmpty || isScheduleFull) {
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
                'Consider saving it first (File > Save Plan). Replace now?',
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

    const meta = `${formatDateTime(schedule.runAt)} - ${schedule.plan.length} items`;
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
 * Renders the scheduled-runs list and the Parallel Runs toggle.
 *
 * @returns {void}
 */
function showSchedules() {
    // Schedule-level toggle only ("Parallel Runs").
    switches.parallelRuns.set(state.parallelMode);

    const list = elements['schedule-list'];
    list.innerHTML = '';
    [...state.scheduledRuns]
        .sort((left, right) => left.runAt - right.runAt)
        .forEach((schedule) => list.appendChild(showScheduleItem(schedule)));
}
