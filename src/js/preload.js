const { contextBridge, ipcRenderer } = require('electron');

// Dedicated bridge for the pytest backend. The renderer reaches it only through
// the PytestClient (pytest-client.js), never directly.
contextBridge.exposeInMainWorld('pytestBackend', {
    // Discovery via pytest --collect-only. Returns { folderPath, expression,
    // tests, warnings?, command, error? }. `pythonPath` selects the interpreter.
    findTests: ({ folderPath, expression, pythonPath }) =>
        ipcRenderer.invoke('pytest:findTests', { folderPath, expression, pythonPath }),

    // Run tests (streaming). Resolves with { runId, tally, totalTime, failed,
    // canceled, reportPath } when the run ends; per-test events arrive via onTestEvent.
    invokeTests: (args) => ipcRenderer.invoke('pytest:invokeTests', args),

    // Subscribe to live run events ({ runId, type:'start'|'result'|'log', ... }).
    // Returns an unsubscribe function.
    onTestEvent: (callback) => {
        const listener = (_event, data) => callback(data);
        ipcRenderer.on('pytest:testEvent', listener);
        return () => ipcRenderer.removeListener('pytest:testEvent', listener);
    },

    // Cancel a running invocation by its run id.
    cancelRun: (runId) => ipcRenderer.invoke('pytest:cancelRun', runId),

    // Scan up from a folder for Python interpreters (venv/conda/poetry/pipenv +
    // system), validated. Returns { interpreters: [{ path, name, source, version, pytest, distance }] }.
    findInterpreters: (folderPath) => ipcRenderer.invoke('pytest:findInterpreters', folderPath),

    // Native picker for a custom interpreter; returns a validated entry or null.
    browseInterpreter: () => ipcRenderer.invoke('pytest:browseInterpreter'),

    // Logical CPU count — used to size the parallel-tests worker pool.
    getCpuCount: () => ipcRenderer.invoke('pytest:getCpuCount')
});

// Dedicated bridge for the Allure backend (serving generated reports).
contextBridge.exposeInMainWorld('allureBackend', {
    // Generate + serve an Allure report and open it in the external browser.
    // Resolves with { ok, url? } or { error }.
    serve: (folderPath) => ipcRenderer.invoke('allure:serve', folderPath),

    // Generate a report and show it in a dedicated in-app Electron window.
    // Resolves with { ok, url? } or { error }.
    openInApp: (folderPath) => ipcRenderer.invoke('allure:openInApp', folderPath),

    // Stop the running external Allure server, if any.
    stop: () => ipcRenderer.invoke('allure:stop')
});

// Safe bridge for app infrastructure (folder picker, plan/report files, state, menu).
// The renderer never touches Node APIs directly — it only calls globalThis.g4.*.
contextBridge.exposeInMainWorld('g4', {
    appName: 'G4 Test Wright',
    version: '0.1.0',

    // Opens the native folder picker. Resolves to the chosen path or null.
    selectTestsFolder: () => ipcRenderer.invoke('g4:selectTestsFolder'),

    // Save a plan object to a JSON file via the native Save dialog.
    // `defaultName` prefills the dialog's file name. Returns { canceled } or { filePath }.
    savePlan: (plan, defaultName) => ipcRenderer.invoke('g4:savePlan', plan, defaultName),

    // Save a plan object to a named file inside a folder (created if missing).
    // Returns { filePath } or { error }.
    savePlanToFolder: (plan, folderPath, fileName) =>
        ipcRenderer.invoke('g4:savePlanToFolder', plan, folderPath, fileName),

    // Load a plan object from a JSON file via the native Open dialog.
    // Returns { canceled }, { filePath, plan }, or { error }.
    loadPlan: () => ipcRenderer.invoke('g4:loadPlan'),

    // Recursively list valid plan files under a folder.
    // Returns { plans: [{ path, relativePath, fileName, itemCount, savedAt, expression }] }.
    listPlans: (folderPath) => ipcRenderer.invoke('g4:listPlans', folderPath),

    // Read + parse a single plan file. Returns { plan } or { error }.
    readPlanFile: (filePath) => ipcRenderer.invoke('g4:readPlanFile', filePath),

    // Recursively list JUnit XML reports under a folder.
    // Returns { reports: [{ path, relativePath, fileName, tests, failures, errors, skipped, time }] }.
    listReports: (folderPath) => ipcRenderer.invoke('g4:listReports', folderPath),

    // Read a single report file's raw XML. Returns { xml } or { error }.
    readReportFile: (filePath) => ipcRenderer.invoke('g4:readReportFile', filePath),

    // Persisted app state (settings.json in userData).
    // loadState returns { state } or {}; saveState returns { ok } or { error }.
    loadState: () => ipcRenderer.invoke('g4:loadState'),
    saveState: (appState) => ipcRenderer.invoke('g4:saveState', appState),

    // Subscribe to File-menu actions ('savePlan' | 'loadPlan').
    onMenuAction: (callback) =>
        ipcRenderer.on('g4:menu', (_event, action) => callback(action))

    // scheduleRun is intentionally not exposed here: the renderer owns the
    // setTimeout-based schedule and reuses runTests when the time arrives.
});
