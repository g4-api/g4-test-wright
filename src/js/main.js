const path = require('node:path');
const fs = require('node:fs/promises');
const { app, BrowserWindow, Menu, ipcMain, dialog } = require('electron');
const pytest = require('./pytest-backend');
const allure = require('./allure-backend');

/**
 * Recursively lists files under a folder matching a file extension.
 *
 * Behavior:
 * - Walks the folder recursively and keeps only files with the given extension
 *   (case-insensitive). Handles the Dirent parentPath/path naming difference.
 * - Throws when the folder can't be read, so callers can map it to an error result.
 *
 * @param {string} folder - The root folder to scan.
 * @param {string} extension - The extension to match, including the dot (e.g. ".json").
 * @returns {Promise<Array<{fullPath: string, relativePath: string, fileName: string}>>}
 */
async function findFilesByExtension(folder, extension) {
    // Recursively read the directory (may throw - left to the caller to handle).
    const entries = await fs.readdir(folder, { recursive: true, withFileTypes: true });

    // Keep only files with the requested extension, resolving each path.
    const files = [];
    const wantedExtension = extension.toLowerCase();

    for (const entry of entries) {
        const isFile = entry.isFile();
        const isWantedExtension = entry.name.toLowerCase().endsWith(wantedExtension);

        if (!isFile || !isWantedExtension) {
            continue;
        }

        // Use parentPath from Dirent to resolve the file location.
        const fullPath = path.join(entry.parentPath, entry.name);

        files.push({
            fullPath,
            relativePath: path.relative(folder, fullPath),
            fileName: entry.name
        });
    }

    return files;
}

/**
 * Returns the path of the persisted settings file beside the app.
 *
 * @returns {string} The absolute settings.json path.
 */
function getSettingsPath() {
    // Resolve the root the app keeps its own data beside: packaged uses the folder that holds the
    // executable (portable, writable); dev uses the project root, so source runs write locally.
    const getDataRoot = () => {
        if (app.isPackaged) {
            return path.dirname(app.getPath('exe'));
        }

        return app.getAppPath();
    };

    // settings.json lives in a private .userdata folder at the data root.
    return path.join(getDataRoot(), '.userdata', 'settings.json');
}

/**
 * Sums a numeric attribute across all <testsuite ...> opening tags.
 *
 * Behavior:
 * - Scans for each `<testsuite ... attribute="N" ...>` and totals the values.
 *
 * @param {string} xml - The JUnit XML text.
 * @param {string} attribute - The attribute name to total (e.g. "tests").
 * @returns {number} The summed value across all suites.
 */
function getSuiteAttributeTotal(xml, attribute) {
    // Match the attribute on every <testsuite> opening tag and total the values.
    const pattern = new RegExp(String.raw`<testsuite\b[^>]*\b${attribute}\s*=\s*"([\d.]+)"`, 'gi');
    let total = 0;
    let match;

    while ((match = pattern.exec(xml)) !== null) {
        const attributeTotal = Number(match[1]);

        if (attributeTotal) {
            total += attributeTotal;
        }
    }

    return total;
}

/**
 * Builds and installs the application menu.
 *
 * Behavior:
 * - File menu relays Save/Load Plan to the focused window's renderer.
 * - View menu keeps the standard reload/devtools/zoom roles available.
 *
 * @returns {void}
 */
function initializeMenu() {
    // Relay a File-menu action to the owning window's renderer.
    const sendMenuAction = (menuItem, window, action) => {
        if (window) {
            window.webContents.send('g4:menu', action);
        }
    };

    // The menu template: a File menu (plan actions) and a standard View menu.
    const template = [
        {
            label: 'File',
            submenu: [
                {
                    label: 'Save Plan...',
                    accelerator: 'CmdOrCtrl+S',
                    click: (menuItem, window) => sendMenuAction(menuItem, window, 'savePlan')
                },
                {
                    label: 'Load Plan...',
                    accelerator: 'CmdOrCtrl+O',
                    click: (menuItem, window) => sendMenuAction(menuItem, window, 'loadPlan')
                },
                { type: 'separator' },
                { role: process.platform === 'darwin' ? 'close' : 'quit' }
            ]
        },
        {
            label: 'View',
            submenu: [
                { role: 'reload' },
                { role: 'forceReload' },
                { role: 'toggleDevTools' },
                { type: 'separator' },
                { role: 'resetZoom' },
                { role: 'zoomIn' },
                { role: 'zoomOut' },
                { type: 'separator' },
                { role: 'togglefullscreen' }
            ]
        }
    ];

    // Install the assembled menu as the application menu.
    Menu.setApplicationMenu(Menu.buildFromTemplate(template));
}

/**
 * Creates the main application window and loads the UI.
 *
 * Behavior:
 * - Uses a content-safe minimum size (sidebar + repo + tree/plan area + resizers).
 * - Runs with the sandboxed-renderer defaults (contextIsolation on, no nodeIntegration).
 *
 * @returns {BrowserWindow} The created window.
 */
function newMainWindow() {
    // Create the window with content-size based minimums and theme background.
    const window = new BrowserWindow({
        width: 1280,
        height: 820,
        // Content-safe minimum: sidebar 270 + repo 250 + Tree/Plan area 685 + 2 resizers.
        useContentSize: true,
        minWidth: 1215,
        minHeight: 600,
        title: 'G4 Test Wright',
        backgroundColor: '#0a0a0a',
        webPreferences: {
            preload: path.join(__dirname, 'preload.js'),
            contextIsolation: true,
            nodeIntegration: false
        }
    });

    // Load the renderer entry point.
    window.loadFile(path.join(__dirname, '..', 'index.html'));
    return window;
}

/**
 * Re-opens the main window when the app is activated with no windows open.
 *
 * Behavior:
 * - On macOS, clicking the dock icon reactivates the app with no windows.
 *
 * @returns {void}
 */
function openWindowOnActivate() {
    // Recreate the window only when none remain.
    if (BrowserWindow.getAllWindows().length === 0) {
        newMainWindow();
    }
}

/**
 * Starts the application: installs the menu and opens the main window.
 *
 * @returns {void}
 */
function startApplication() {
    // Install the application menu, then open the main window.
    initializeMenu();
    newMainWindow();
}

/**
 * Quits the app once all windows are closed (except on macOS).
 *
 * @returns {void}
 */
function stopApplicationOnExit() {
    // macOS apps conventionally stay running until explicitly quit.
    if (process.platform !== 'darwin') {
        app.quit();
    }
}

/**
 * Tests whether a parsed object is a valid G4 test plan.
 *
 * Behavior:
 * - Requires the plan type marker and an items array.
 *
 * @param {*} plan - The parsed value to test.
 * @returns {boolean} True when it is a valid plan object.
 */
function testPlanObject(plan) {
    // A valid plan carries the type marker and an items array.
    return plan?.type === 'g4-pytest-plan' && Array.isArray(plan.items);
}

/* ===== pytest backend (thin delegations to pytest-backend.js) ===== */

// Native picker for a custom interpreter, validated before returning.
ipcMain.handle('pytest:browseInterpreter', (event) =>
    pytest.browseInterpreter(BrowserWindow.fromWebContents(event.sender)));

// Logical CPU count - used to size the parallel-run worker pool.
ipcMain.handle('pytest:getCpuCount', () => pytest.getCpuCount());

// Discover tests via pytest --collect-only.
ipcMain.handle('pytest:findTests', (_event, args = {}) => pytest.findTests(args));

// Discover, dedup, validate and order all interpreters reachable from a folder.
ipcMain.handle('pytest:findInterpreters', (_event, folder = '') => pytest.findInterpreters(folder));

// Run the given tests, streaming per-test events back to the requesting renderer.
ipcMain.handle('pytest:invokeTests', (event, args = {}) =>
    pytest.invokeTests(args, (payload) => {
        if (!event.sender.isDestroyed()) {
            event.sender.send('pytest:testEvent', payload);
        }
    }));

// Stop a running pytest invocation by its run id.
ipcMain.handle('pytest:stopRun', (_event, runId) => pytest.stopRun(runId));

/* ===== Allure backend ===== */

ipcMain.handle('allure:serve', (_event, folderPath) => allure.serveAllure(folderPath));
ipcMain.handle('allure:openInApp', (_event, folderPath) => allure.openAllureInApp(folderPath));
ipcMain.handle('allure:stop', () => allure.stopAllure());

/* ===== App infrastructure (plans, reports, state, folder picker) ===== */

// Recursively find *.json files under a folder, keeping only valid plans.
ipcMain.handle('g4:listPlans', async (_event, folderPath) => {
    if (!folderPath) {
        return { plans: [] };
    }

    // List candidate JSON files; a read failure becomes an error result.
    let files;
    try {
        files = await findFilesByExtension(folderPath, '.json');
    } catch (error) {
        return { plans: [], error: error.message };
    }

    // Parse each file, keeping only valid plan objects.
    const plans = [];

    for (const file of files) {
        try {
            const plan = JSON.parse(await fs.readFile(file.fullPath, 'utf8'));

            if (!testPlanObject(plan)) {
                continue;
            }

            plans.push({
                path: file.fullPath,
                relativePath: file.relativePath,
                fileName: file.fileName,
                itemCount: plan.items.length,
                savedAt: plan.savedAt || '',
                expression: plan.expression || ''
            });
        } catch {
            // Skip unreadable / non-JSON / non-plan files.
        }
    }

    // Order plans by their path relative to the scanned folder.
    plans.sort((left, right) => left.relativePath.localeCompare(right.relativePath));
    return { plans };
});

// Recursively find *.xml JUnit reports under a folder.
ipcMain.handle('g4:listReports', async (_event, folderPath) => {
    if (!folderPath) {
        return { reports: [] };
    }

    // List candidate XML files; a read failure becomes an error result.
    let files;
    try {
        files = await findFilesByExtension(folderPath, '.xml');
    } catch (error) {
        return { reports: [], error: error.message };
    }

    // Keep only JUnit-style XML and summarize each report's counts.
    const reports = [];

    for (const file of files) {
        try {
            const xml = await fs.readFile(file.fullPath, 'utf8');
            const suitePattern = /<testsuite\b/i;

            // Only JUnit-style XML carries a <testsuite> tag.
            if (!suitePattern.test(xml)) {
                continue;
            }

            // Prefer the aggregate <testsuites> tag when present, else sum the individual suites.
            const rootPattern = /<testsuites\b[^>]*>/i;
            const root = rootPattern.exec(xml);

            // Reads one numeric attribute from the aggregate tag if present, else by summing suites.
            const getAttribute = (name) => {
                if (!root) {
                    return getSuiteAttributeTotal(xml, name);
                }

                const attributePattern = new RegExp(String.raw`\b${name}\s*=\s*"([\d.]+)"`, 'i');
                const match = attributePattern.exec(root[0]);

                if (!match) {
                    return getSuiteAttributeTotal(xml, name);
                }

                return Number(match[1]) || 0;
            };

            const stat = await fs.stat(file.fullPath);
            reports.push({
                path: file.fullPath,
                relativePath: file.relativePath,
                fileName: file.fileName,
                modifiedAt: stat.mtimeMs,
                tests: getAttribute('tests'),
                failures: getAttribute('failures'),
                errors: getAttribute('errors'),
                skipped: getAttribute('skipped'),
                time: getAttribute('time')
            });
        } catch {
            // Skip unreadable files.
        }
    }

    // Order reports by their path relative to the scanned folder.
    reports.sort((left, right) => left.relativePath.localeCompare(right.relativePath));
    return { reports };
});

// Load a plan object from a JSON file chosen via the native dialog.
ipcMain.handle('g4:loadPlan', async (event) => {
    // Prompt for a JSON file scoped to the requesting window.
    const window = BrowserWindow.fromWebContents(event.sender);
    const result = await dialog.showOpenDialog(window, {
        title: 'Load Test Plan',
        properties: ['openFile'],
        filters: [{ name: 'JSON', extensions: ['json'] }]
    });

    if (result.canceled || result.filePaths.length === 0) {
        return { canceled: true };
    }

    // Parse the chosen file, reporting a read/parse failure rather than throwing.
    const filePath = result.filePaths[0];
    try {
        const plan = JSON.parse(await fs.readFile(filePath, 'utf8'));
        return { filePath, plan };
    } catch (error) {
        return { error: error.message, filePath };
    }
});

ipcMain.handle('g4:loadState', async () => {
    // Return the parsed state, or {} when missing/unreadable (caller uses defaults).
    try {
        const state = JSON.parse(await fs.readFile(getSettingsPath(), 'utf8'));
        return { state };
    } catch {
        // Missing or unreadable state lets the caller fall back to defaults.
        return {};
    }
});

// Read + parse a single plan file.
ipcMain.handle('g4:readPlanFile', async (_event, filePath) => {
    // Parse the file, reporting a read/parse failure rather than throwing.
    try {
        const plan = JSON.parse(await fs.readFile(filePath, 'utf8'));
        return { plan };
    } catch (error) {
        return { error: error.message };
    }
});

// Read a single report file's raw XML (parsed in the renderer via DOMParser).
ipcMain.handle('g4:readReportFile', async (_event, filePath) => {
    // Return the raw XML, reporting a read failure rather than throwing.
    try {
        return { xml: await fs.readFile(filePath, 'utf8') };
    } catch (error) {
        return { error: error.message };
    }
});

// Save a plan object to a JSON file chosen via the native dialog.
ipcMain.handle('g4:savePlan', async (event, plan, defaultName) => {
    // Prompt for a destination scoped to the requesting window.
    const window = BrowserWindow.fromWebContents(event.sender);
    const result = await dialog.showSaveDialog(window, {
        title: 'Save Test Plan',
        defaultPath: defaultName || 'plan.json',
        filters: [{ name: 'JSON', extensions: ['json'] }]
    });

    if (result.canceled || !result.filePath) {
        return { canceled: true };
    }

    // Write the plan as pretty-printed JSON.
    await fs.writeFile(result.filePath, JSON.stringify(plan, null, 2), 'utf8');
    return { filePath: result.filePath };
});

// Save a plan object to a named file inside a folder (created if missing).
ipcMain.handle('g4:savePlanToFolder', async (_event, plan, folderPath, fileName) => {
    // Write the plan into the folder, creating intermediate directories first.
    try {
        await fs.mkdir(folderPath, { recursive: true });
        const filePath = path.join(folderPath, fileName);
        await fs.writeFile(filePath, JSON.stringify(plan, null, 2), 'utf8');
        return { filePath };
    } catch (error) {
        return { error: error.message };
    }
});

ipcMain.handle('g4:saveState', async (_event, appState) => {
    // Persist the state as pretty-printed JSON, reporting any write failure.
    try {
        const settingsPath = getSettingsPath();
        // The .userdata folder won't pre-exist like Electron's userData did.
        await fs.mkdir(path.dirname(settingsPath), { recursive: true });
        await fs.writeFile(settingsPath, JSON.stringify(appState, null, 2), 'utf8');
        return { ok: true };
    } catch (error) {
        return { error: error.message };
    }
});

// Real Electron folder picker - the only non-simulated operation for now.
ipcMain.handle('g4:selectTestsFolder', async () => {
    // Show the native directory chooser.
    const result = await dialog.showOpenDialog({
        title: 'Select Tests Folder',
        properties: ['openDirectory']
    });

    // A cancel or empty selection resolves to null.
    if (result.canceled || result.filePaths.length === 0) {
        return null;
    }

    return result.filePaths[0];
});

// Wire the application lifecycle at the module root.
app.whenReady().then(startApplication);
app.on('activate', openWindowOnActivate);
app.on('window-all-closed', stopApplicationOnExit);
