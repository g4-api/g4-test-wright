const path = require('node:path');
const fsSync = require('node:fs');
const os = require('node:os');
const http = require('node:http');
const { spawnSync } = require('node:child_process');
const { app, BrowserWindow } = require('electron');

/*
 * Allure backend.
 *
 * The single place that drives the bundled Allure command-line tool. The main
 * process exposes it over IPC and the renderer reaches it only through the
 * globalThis.allureBackend bridge. Allure itself is a Java application, so a
 * working `java` on PATH is required; missing Java surfaces as a normal error.
 *
 * Two ways to view a report:
 * - serveAllure: `allure serve`, which opens the system browser (external).
 * - openAllureInApp: generate a static report, serve it from a tiny localhost
 *   server, and show it in a dedicated Electron window (no external browser).
 *
 * Only one of each runs at a time, and everything is torn down on app quit.
 */

// External `allure serve` child process (null when none).
let serverProcess = null;

// In-app report: its static server, window, and temp report directory.
let reportServer = null;
let reportWindow = null;
let reportDir = '';

// ---- Public API ----

/**
 * Generates a static Allure report and shows it in a dedicated Electron window.
 *
 * Behavior:
 * - Validates the folder; tears down any previous in-app report first.
 * - `allure generate` to a temp dir (errors on a non-zero exit, e.g. no Java).
 * - Serves the temp report over localhost and loads it in a new BrowserWindow.
 * - The window's close stops its server and removes the temp dir.
 *
 * @param {string} resultsFolder - The Allure results directory.
 * @returns {Promise<{ok: boolean, url?: string}|{error: string}>} The result.
 *
 * @remarks
 * Mutates module-level singleton state (report server, window, and temp dir) because at most
 * one in-app report exists at a time; see the file header.
 */
function openAllureInApp(resultsFolder) {
    return new Promise((resolve) => {
        // Shared completion gate: the child can emit both 'error' and 'close', so only the first result wins.
        const finish = newSingleCompletion(resolve);

        // Assigned once generation starts; every failure path after that point must remove this temp dir.
        let outputDir = '';

        // Window 'closed' handler: clear only this window (not a newer one) before tearing down the rest.
        const onReportWindowClosed = (closedWindow) => {
            if (reportWindow === closedWindow) {
                reportWindow = null;
            }

            stopInApp();
        };

        // Static server is up - take ownership of its handles at module level and open the report window.
        const onReportServerStarted = ({ server, port }) => {
            reportServer = server;
            reportDir = outputDir;
            const url = `http://127.0.0.1:${port}/`;

            const window = new BrowserWindow({
                width: 1200,
                height: 820,
                title: 'Allure Report',
                backgroundColor: '#0a0a0c',
                autoHideMenuBar: true,
                webPreferences: { contextIsolation: true, nodeIntegration: false }
            });

            reportWindow = window;
            window.setMenuBarVisibility(false);
            window.loadURL(url);

            // Bind the window explicitly so a stale 'closed' event never erases a newer report window.
            window.on('closed', onReportWindowClosed.bind(null, window));

            finish({ ok: true, url });
        };

        // Any failure once the temp dir exists - a generate launch/runtime error, or a server that
        // never came up after a good generate. In every case the report has no owner, so drop the
        // temp dir and surface the error.
        const onReportFailure = (error) => {
            removeDirectory(outputDir);
            finish({ error: error.message });
        };

        // Generation finished - a non-zero code (commonly missing Java) is a clean-up-and-report case.
        const onGenerateClose = (code) => {
            if (code !== 0) {
                removeDirectory(outputDir);
                finish({ error: `allure generate exited (code ${code}). Is Java installed and on your PATH?` });
                return;
            }

            // Report generated - serve it locally, then open the window.
            startStaticServer(outputDir)
                .then(onReportServerStarted)
                .catch(onReportFailure);
        };

        // Validate before creating temp files so an invalid selection leaves no cleanup work.
        const resultsError = getResultsError(resultsFolder);

        if (resultsError) {
            finish({ error: resultsError });
            return;
        }

        // Load the bundled Allure CLI lazily; its path differs between dev and packaged builds.
        let runAllure;

        try {
            runAllure = require(getAllureBase());
        } catch (error) {
            finish({ error: `Allure CLI not available: ${error.message}` });
            return;
        }

        // Only one in-app report can own the singleton server/window/temp-dir state at a time.
        stopInApp();

        // Generate into a fresh temp dir so the source results folder stays untouched.
        outputDir = fsSync.mkdtempSync(path.join(os.tmpdir(), 'g4-allure-report-'));
        let child;

        // Spawn `allure generate`; a throw here means the CLI could not be launched at all.
        try {
            child = runAllure(['generate', resultsFolder, '-o', outputDir, '--clean']);
        } catch (error) {
            removeDirectory(outputDir);
            finish({ error: error.message });
            return;
        }

        console.log(`[allure.openInApp] generate ${resultsFolder} -> ${outputDir}`);

        child.on('error', onReportFailure);
        child.on('close', onGenerateClose);
    });
}

/**
 * Serves an Allure report from a results folder in the external browser.
 *
 * Behavior:
 * - Validates the folder; restarts cleanly (kills any previous server).
 * - Uses allure-commandline's launcher; resolves { ok } once the server stays
 *   up briefly, or { error } on an early non-zero exit (e.g. Java missing).
 *
 * @param {string} resultsFolder - The Allure results directory.
 * @returns {Promise<{ok: boolean}|{error: string}>} The serve result.
 *
 * @remarks
 * Mutates the module-level serverProcess singleton because only one external `allure serve`
 * runs at a time. The exported name is kept (`serve`) as it is part of the IPC API contract.
 */
function serveAllure(resultsFolder) {
    return new Promise((resolve) => {
        // Shared completion gate: an early 'error'/'close' wins over the success timer below.
        const finish = newSingleCompletion(resolve);

        // Holds the spawned child so the handlers can verify ownership before clearing module state.
        let child;

        // Failed to launch - clear the handle (only if still ours) and report.
        const onServeError = (error) => {
            if (serverProcess === child) {
                serverProcess = null;
            }

            finish({ error: error.message });
        };

        // Early exit means the server never came up (commonly missing Java).
        const onServeClose = (code) => {
            if (serverProcess === child) {
                serverProcess = null;
            }

            finish({ error: `allure exited (code ${code}). Is Java installed and on your PATH?` });
        };

        // `allure serve` has no ready signal; if it stays up ~3s, treat the launch as successful.
        const onServeReadyTimeout = () => finish({ ok: true });

        // Validate up front so a bad folder never spawns a child process.
        const resultsError = getResultsError(resultsFolder);

        if (resultsError) {
            finish({ error: resultsError });
            return;
        }

        // Load the bundled Allure CLI lazily; its path differs between dev and packaged builds.
        let runAllure;

        try {
            runAllure = require(getAllureBase());
        } catch (error) {
            finish({ error: `Allure CLI not available: ${error.message}` });
            return;
        }

        // Only one external `allure serve` runs at a time.
        stopAllure();

        // Spawn `allure serve`; a throw here means the CLI could not be launched at all.
        try {
            child = runAllure(['serve', resultsFolder]);
        } catch (error) {
            finish({ error: error.message });
            return;
        }

        serverProcess = child;
        console.log(`[allure.serve] serve ${resultsFolder}`);

        child.on('error', onServeError);
        child.on('close', onServeClose);

        setTimeout(onServeReadyTimeout, 3000);
    });
}

/**
 * Kills the external `allure serve` process tree, if any.
 *
 * @returns {void}
 *
 * @remarks
 * Mutates the module-level serverProcess singleton (clears it before killing so a late
 * `close` event does not act on a stale handle).
 */
function stopAllure() {
    if (!serverProcess) {
        return;
    }

    // Clear the handle before killing so a late 'close' event won't act on this stale process.
    const { pid } = serverProcess;
    serverProcess = null;

    // Windows needs taskkill /T to take down the whole Java process tree; POSIX can signal directly.
    try {
        if (process.platform === 'win32') {
            spawnSync('taskkill', ['/pid', String(pid), '/T', '/F']);
        } else {
            process.kill(pid, 'SIGTERM');
        }
    } catch {
        // Already gone - nothing to do.
    }
}

// ---- Private helpers ----

/**
 * Resolves the bundled allure-commandline package directory for the current
 * packaging (dev node_modules vs. the build's extraResources copy).
 *
 * @returns {string} The absolute path to the allure-commandline package.
 *
 * @remarks
 * Compute-only: derives a path from the packaging mode without mutating state.
 */
function getAllureBase() {
    return app.isPackaged
        ? path.join(process.resourcesPath, 'allure-commandline')
        : path.join(app.getAppPath(), 'node_modules', 'allure-commandline');
}

/**
 * Maps a file extension to a Content-Type for the static report server.
 *
 * @param {string} extension - The file extension (with dot).
 * @returns {string} The content type.
 *
 * @remarks
 * Compute-only: a pure extension-to-type lookup with no state.
 */
function getContentType(extension) {
    switch (extension.toLowerCase()) {
        case '.html': return 'text/html; charset=utf-8';
        case '.js':
        case '.mjs': return 'text/javascript; charset=utf-8';
        case '.css': return 'text/css; charset=utf-8';
        case '.json':
        case '.map': return 'application/json; charset=utf-8';
        case '.svg': return 'image/svg+xml';
        case '.png': return 'image/png';
        case '.jpg':
        case '.jpeg': return 'image/jpeg';
        case '.gif': return 'image/gif';
        case '.ico': return 'image/x-icon';
        case '.woff': return 'font/woff';
        case '.woff2': return 'font/woff2';
        case '.ttf': return 'font/ttf';
        default: return 'application/octet-stream';
    }
}

/**
 * Validates an Allure results folder.
 *
 * @param {string} resultsFolder - The folder to check.
 * @returns {string} An error message, or '' when the folder is usable.
 *
 * @remarks
 * Compute-only: inspects the folder and returns a message without mutating state.
 */
function getResultsError(resultsFolder) {
    // Missing folder is the common first-run case; echo the path back to the user.
    if (!resultsFolder || !fsSync.existsSync(resultsFolder)) {
        return `Allure results folder not found: ${resultsFolder || '(none)'}`;
    }

    // An empty directory means tests ran without Allure collection enabled.
    try {
        if (fsSync.readdirSync(resultsFolder).length === 0) {
            return `No Allure results in ${resultsFolder} - run tests with Collect enabled first.`;
        }
    } catch (error) {
        return `Cannot read Allure results folder: ${error.message}`;
    }

    return '';
}

/**
 * Creates a completion callback that resolves an async operation at most once.
 *
 * An Allure launch can race itself - the child may emit both 'error' and 'close', and
 * serveAllure also adds a success timer. This centralizes the "first result wins" rule so
 * openAllureInApp and serveAllure share one completion behavior instead of copying it.
 *
 * @param {(result: object) => void} resolve - The Promise resolve function to guard.
 * @returns {(result: object) => void} A completion callback that forwards only the first result.
 *
 * @remarks
 * Uses explicit closure state because the returned function must remember whether the
 * operation already completed across multiple async callbacks.
 */
function newSingleCompletion(resolve) {
    let settled = false;

    return (result) => {
        if (settled) {
            return;
        }

        settled = true;
        resolve(result);
    };
}

/**
 * Removes a directory tree, ignoring any error.
 *
 * @param {string} directory - The directory to remove.
 * @returns {void}
 *
 * @remarks
 * Side-effecting filesystem helper that swallows errors by design - a leftover temp dir is harmless.
 */
function removeDirectory(directory) {
    if (!directory) {
        return;
    }

    try {
        fsSync.rmSync(directory, { recursive: true, force: true });
    } catch {
        // Best effort - a leftover temp dir is harmless.
    }
}

/**
 * Starts a localhost-only static file server for a generated report directory.
 *
 * Behavior:
 * - Binds to 127.0.0.1 on an ephemeral port; resolves with the server + port.
 * - Refuses paths that escape the root; serves index.html for "/" or misses
 *   (the Allure SPA fetches its data over XHR, so file:// would not work).
 *
 * @param {string} rootDirectory - The directory to serve.
 * @returns {Promise<{server: http.Server, port: number}>} The running server.
 *
 * @remarks
 * Does not touch module-level state: it returns the server and port for the caller to own.
 */
function startStaticServer(rootDirectory) {
    return new Promise((resolve, reject) => {
        // Maps a request URL to a safe absolute path under the root, or '' when it escapes the root.
        const getSafeFilePath = (requestUrl) => {
            // Strip the query string and decode; malformed encoding falls back to the root.
            let urlPath;

            try {
                urlPath = decodeURIComponent((requestUrl || '/').split('?')[0]);
            } catch {
                urlPath = '/';
            }

            // Resolve under the root and reject any traversal outside it.
            const filePath = path.normalize(path.join(rootDirectory, urlPath));

            if (filePath !== rootDirectory && !filePath.startsWith(rootDirectory + path.sep)) {
                return '';
            }

            // Directories and unknown paths fall back to the SPA entry point.
            let stat = null;

            try {
                stat = fsSync.statSync(filePath);
            } catch {
                stat = null;
            }

            if (!stat || stat.isDirectory()) {
                return path.join(rootDirectory, 'index.html');
            }

            return filePath;
        };

        // Streams the resolved file to the response; a read miss is the only remaining 404 path.
        const sendFile = (response, filePath) => {
            fsSync.readFile(filePath, (error, data) => {
                if (error) {
                    response.writeHead(404);
                    response.end('Not found');
                    return;
                }

                response.writeHead(200, { 'Content-Type': getContentType(path.extname(filePath)) });
                response.end(data);
            });
        };

        // Request handler: enforce the root boundary, then serve the resolved file.
        const onStaticRequest = (request, response) => {
            const filePath = getSafeFilePath(request.url);

            // An empty path means the request tried to traverse outside the served root.
            if (!filePath) {
                response.writeHead(403);
                response.end('Forbidden');
                return;
            }

            sendFile(response, filePath);
        };

        // Server is listening on its ephemeral port - hand the server and port back to the caller.
        const onServerListening = () => resolve({ server, port: server.address().port });

        const server = http.createServer(onStaticRequest);

        server.on('error', reject);

        // Bind to loopback on an OS-assigned ephemeral port (0) so the report stays local.
        server.listen(0, '127.0.0.1', onServerListening);
    });
}

/**
 * Tears down the in-app report (window, static server, temp report dir).
 *
 * @returns {void}
 *
 * @remarks
 * Mutates the module-level in-app report state (server, window, and temp dir).
 */
function stopInApp() {
    // Close the static server first so nothing keeps serving a half-torn-down report.
    if (reportServer) {
        try {
            reportServer.close();
        } catch {
            // Already closed.
        }
        reportServer = null;
    }

    // Detach the window ref before destroying so its 'closed' handler won't re-enter teardown.
    if (reportWindow) {
        const window = reportWindow;
        reportWindow = null;

        try {
            if (!window.isDestroyed()) {
                window.destroy();
            }
        } catch {
            // Already destroyed.
        }
    }

    // Finally drop the temp report dir.
    removeDirectory(reportDir);
    reportDir = '';
}

// Tear everything down so nothing outlives the app.
app.on('will-quit', () => {
    stopAllure();
    stopInApp();
});

module.exports = { serveAllure, openAllureInApp, stopAllure };
