'use strict';

/*
 * Renderer Allure reports: folder, toggles, and open (in-app/browser).
 */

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

    switches.allure.set(state.allureEnabled);
    switches.allureBrowser.set(state.allureOpenInBrowser);
}
