'use strict';

/*
 * Renderer Allure reports: folder, toggles, and open (in-app/browser).
 */

/**
 * Returns the default Allure results folder for the current project.
 *
 * @returns {string} The "<rootdir>/.allure-results" path, or '' when unknown.
 *
 * @remarks
 * Uses explicit renderer state because the default folder follows the currently selected
 * project root and must stay aligned with the app's folder selection.
 */
function getDefaultAllureFolder() {
    let rootDirectory = state.rootdir;

    if (!rootDirectory) {
        rootDirectory = state.folderPath;
    }

    if (!rootDirectory) {
        return '';
    }

    // Keep Allure results beside the automatic reports folder under the project root.
    return joinPath(rootDirectory, '.allure-results');
}

/**
 * Generates the Allure report and opens it in-app or in an external browser.
 *
 * Behavior:
 * - Uses the chosen folder, else the default ".allure-results" under the root directory.
 * - The browser toggle selects the backend path.
 * - The Open button is disabled while backend startup is in progress.
 *
 * @returns {Promise<void>}
 *
 * @remarks
 * Uses explicit renderer state because opening an Allure report reads the selected folder,
 * disables the Open button during backend work, and refreshes the section after completion.
 */
async function openAllure() {
    let allureResultsFolder = state.allureFolderPath;

    if (!allureResultsFolder) {
        allureResultsFolder = getDefaultAllureFolder();
    }

    if (!allureResultsFolder) {
        writeLog('Select an Allure results folder first.', 'warn');
        return;
    }

    const isOpenInBrowser = state.allureOpenInBrowser;
    const openingTarget = isOpenInBrowser
        ? ' in your browser'
        : ' in a new window';

    writeLog(`Opening Allure report from ${allureResultsFolder}${openingTarget}...`, 'info');

    // Disable Open while the backend starts so repeated clicks cannot spawn duplicate reports.
    elements['btn-open-allure'].disabled = true;

    const openResult = isOpenInBrowser
        ? await globalThis.allureBackend.serve(allureResultsFolder)
        : await globalThis.allureBackend.openInApp(allureResultsFolder);

    // Re-render the section after backend completion to restore button state from current data.
    showAllure();

    const isResultMissing = !openResult;
    const isResultError = !!openResult?.error;

    if (isResultMissing || isResultError) {
        let errorMessage = 'unknown error';

        if (openResult?.error) {
            errorMessage = openResult.error;
        }

        writeLog(`Allure open failed: ${errorMessage}`, 'fail');
        return;
    }

    let reportUrlText = '';

    if (openResult.url) {
        reportUrlText = ` at ${openResult.url}`;
    }

    let successMessage = 'Allure report opened in a new window.';

    if (isOpenInBrowser) {
        successMessage = `Allure report serving${reportUrlText} - opening in your browser.`;
    }

    writeLog(successMessage, 'info');
}

/**
 * Prompts for an Allure results folder and stores it.
 *
 * @returns {Promise<void>}
 *
 * @remarks
 * Uses explicit renderer state because the selected folder is persisted in app state and
 * immediately reflected across the rendered UI.
 */
async function selectAllureFolder() {
    const allureResultsFolder = await globalThis.g4.selectTestsFolder();

    if (!allureResultsFolder) {
        return;
    }

    state.allureFolderPath = allureResultsFolder;
    writeLog(`Allure results folder selected: ${allureResultsFolder}`, 'info');
    showApp();
}

/**
 * Renders the Allure Reports section header.
 *
 * @returns {void}
 *
 * @remarks
 * Uses explicit renderer state because the section mirrors selected paths and toggle values
 * controlled elsewhere in the app.
 */
function showAllure() {
    let allureResultsFolder = state.allureFolderPath;

    if (!allureResultsFolder) {
        allureResultsFolder = getDefaultAllureFolder();
    }

    let folderTitle = 'No folder selected';
    let folderText = 'No folder selected';

    if (allureResultsFolder) {
        folderTitle = `Allure results folder: ${allureResultsFolder}`;
        folderText = allureResultsFolder;
    }

    elements['allure-folder'].textContent = folderText;
    elements['btn-select-allure-folder'].title = folderTitle;
    elements['btn-open-allure'].disabled = !allureResultsFolder;

    switches.allure.set(state.allureEnabled);
    switches.allureBrowser.set(state.allureOpenInBrowser);
}
