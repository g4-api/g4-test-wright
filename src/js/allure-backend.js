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

/**
 * Resolves the bundled allure-commandline package directory for the current
 * packaging (dev node_modules vs. the build's extraResources copy).
 *
 * @returns {string} The absolute path to the allure-commandline package.
 */
function getAllureBase() {
    return app.isPackaged
        ? path.join(process.resourcesPath, 'allure-commandline')
        : path.join(app.getAppPath(), 'node_modules', 'allure-commandline');
}

/**
 * Validates an Allure results folder.
 *
 * @param {string} resultsFolder - The folder to check.
 * @returns {string} An error message, or '' when the folder is usable.
 */
function getResultsError(resultsFolder) {
    if (!resultsFolder || !fsSync.existsSync(resultsFolder)) {
        return `Allure results folder not found: ${resultsFolder || '(none)'}`;
    }
    try {
        if (fsSync.readdirSync(resultsFolder).length === 0) {
            return `No Allure results in ${resultsFolder} — run tests with Collect enabled first.`;
        }
    } catch (error) {
        return `Cannot read Allure results folder: ${error.message}`;
    }
    return '';
}

/**
 * Removes a directory tree, ignoring any error.
 *
 * @param {string} directory - The directory to remove.
 * @returns {void}
 */
function removeDir(directory) {
    if (!directory) {
        return;
    }
    try {
        fsSync.rmSync(directory, { recursive: true, force: true });
    } catch {
        // Best effort — a leftover temp dir is harmless.
    }
}

/**
 * Kills the external `allure serve` process tree, if any.
 *
 * @returns {void}
 */
function stopAllure() {
    if (!serverProcess) {
        return;
    }
    const { pid } = serverProcess;
    serverProcess = null;
    try {
        if (process.platform === 'win32') {
            spawnSync('taskkill', ['/pid', String(pid), '/T', '/F']);
        } else {
            process.kill(pid, 'SIGTERM');
        }
    } catch {
        // Already gone — nothing to do.
    }
}

/**
 * Tears down the in-app report (window, static server, temp report dir).
 *
 * @returns {void}
 */
function stopInApp() {
    if (reportServer) {
        try {
            reportServer.close();
        } catch {
            // Already closed.
        }
        reportServer = null;
    }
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
    removeDir(reportDir);
    reportDir = '';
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
 */
function serveAllure(resultsFolder) {
    return new Promise((resolve) => {
        const resultsError = getResultsError(resultsFolder);
        if (resultsError) {
            resolve({ error: resultsError });
            return;
        }

        let runAllure;
        try {
            runAllure = require(getAllureBase());
        } catch (error) {
            resolve({ error: `Allure CLI not available: ${error.message}` });
            return;
        }

        stopAllure();   // one external server at a time

        let child;
        try {
            child = runAllure(['serve', resultsFolder]);
        } catch (error) {
            resolve({ error: error.message });
            return;
        }
        serverProcess = child;
        console.log(`[allure.serve] serve ${resultsFolder}`);

        let settled = false;
        const finish = (result) => {
            if (!settled) {
                settled = true;
                resolve(result);
            }
        };
        child.on('error', (error) => {
            if (serverProcess === child) {
                serverProcess = null;
            }
            finish({ error: error.message });
        });
        child.on('close', (code) => {
            if (serverProcess === child) {
                serverProcess = null;
            }
            finish({ error: `allure exited (code ${code}). Is Java installed and on your PATH?` });
        });
        setTimeout(() => finish({ ok: true }), 3000);
    });
}

/**
 * Maps a file extension to a Content-Type for the static report server.
 *
 * @param {string} extension - The file extension (with dot).
 * @returns {string} The content type.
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
 * Starts a localhost-only static file server for a generated report directory.
 *
 * Behavior:
 * - Binds to 127.0.0.1 on an ephemeral port; resolves with the server + port.
 * - Refuses paths that escape the root; serves index.html for "/" or misses
 *   (the Allure SPA fetches its data over XHR, so file:// would not work).
 *
 * @param {string} rootDir - The directory to serve.
 * @returns {Promise<{server: http.Server, port: number}>} The running server.
 */
function startStaticServer(rootDir) {
    return new Promise((resolve, reject) => {
        const server = http.createServer((request, response) => {
            let urlPath;
            try {
                urlPath = decodeURIComponent((request.url || '/').split('?')[0]);
            } catch {
                urlPath = '/';
            }

            // Resolve under the root and reject any traversal outside it.
            let filePath = path.normalize(path.join(rootDir, urlPath));
            if (filePath !== rootDir && !filePath.startsWith(rootDir + path.sep)) {
                response.writeHead(403);
                response.end('Forbidden');
                return;
            }

            // Directories and unknown paths fall back to the SPA entry point.
            let stat = null;
            try {
                stat = fsSync.statSync(filePath);
            } catch {
                stat = null;
            }
            if (!stat || stat.isDirectory()) {
                filePath = path.join(rootDir, 'index.html');
            }

            fsSync.readFile(filePath, (error, data) => {
                if (error) {
                    response.writeHead(404);
                    response.end('Not found');
                    return;
                }
                response.writeHead(200, { 'Content-Type': getContentType(path.extname(filePath)) });
                response.end(data);
            });
        });

        server.on('error', reject);
        server.listen(0, '127.0.0.1', () => resolve({ server, port: server.address().port }));
    });
}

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
 */
function openAllureInApp(resultsFolder) {
    return new Promise((resolve) => {
        const resultsError = getResultsError(resultsFolder);
        if (resultsError) {
            resolve({ error: resultsError });
            return;
        }

        let runAllure;
        try {
            runAllure = require(getAllureBase());
        } catch (error) {
            resolve({ error: `Allure CLI not available: ${error.message}` });
            return;
        }

        stopInApp();   // one in-app report at a time

        const outputDir = fsSync.mkdtempSync(path.join(os.tmpdir(), 'g4-allure-report-'));
        let child;
        try {
            child = runAllure(['generate', resultsFolder, '-o', outputDir, '--clean']);
        } catch (error) {
            removeDir(outputDir);
            resolve({ error: error.message });
            return;
        }
        console.log(`[allure.openInApp] generate ${resultsFolder} -> ${outputDir}`);

        let settled = false;
        const finish = (result) => {
            if (!settled) {
                settled = true;
                resolve(result);
            }
        };

        child.on('error', (error) => {
            removeDir(outputDir);
            finish({ error: error.message });
        });
        child.on('close', (code) => {
            if (code !== 0) {
                removeDir(outputDir);
                finish({ error: `allure generate exited (code ${code}). Is Java installed and on your PATH?` });
                return;
            }

            // Report generated — serve it locally and open the window.
            startStaticServer(outputDir).then(({ server, port }) => {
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
                window.on('closed', () => {
                    // The window is gone; clear it before tearing down the rest.
                    if (reportWindow === window) {
                        reportWindow = null;
                    }
                    stopInApp();
                });

                finish({ ok: true, url });
            }).catch((error) => {
                removeDir(outputDir);
                finish({ error: error.message });
            });
        });
    });
}

// Tear everything down so nothing outlives the app.
app.on('will-quit', () => {
    stopAllure();
    stopInApp();
});

module.exports = { serveAllure, openAllureInApp, stopAllure };
