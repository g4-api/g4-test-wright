'use strict';

/*
 * Renderer JUnit reports: scan, list, viewer, and report-to-plan conversion.
 */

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
 * Sets the reports date filter from the date input.
 *
 * @returns {void}
 */
function setReportDateFilter() {
    state.reportDateFilter = elements['report-date-filter'].value;
    showApp();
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

    switches.reportsAppend.set(state.reportsAppendMode);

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
