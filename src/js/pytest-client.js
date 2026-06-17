'use strict';

/*
 * Pytest client.
 *
 * The single abstraction the application uses to talk to tests. The rest of the
 * renderer never calls window.g4 for pytest directly — it goes through this client,
 * which forwards over the IPC bridge to the main-process pytest backend
 * (pytest-backend.js). Keeping every pytest action behind one client means the
 * transport (or a future real runner) can change without touching the UI.
 *
 * One shared instance is exposed as the global `testClient`.
 */
(function () {
    class PytestClient {
        /**
         * Opens the native picker for a custom interpreter and validates the choice.
         *
         * @returns {Promise<object|null>} A validated interpreter entry, or null on cancel.
         */
        addCustomInterpreter() {
            return globalThis.pytestBackend.browseInterpreter();
        }

        /**
         * Discovers, validates and orders the Python interpreters for a folder.
         *
         * @param {object} options - Lookup options.
         * @param {string} options.folder - The tests folder to scan from.
         * @returns {Promise<{interpreters: Array<object>}>} The ordered interpreter list.
         */
        findInterpreters({ folder }) {
            return globalThis.pytestBackend.findInterpreters(folder);
        }

        /**
         * Discovers tests for a folder via pytest --collect-only.
         *
         * @param {object} options - Discovery options.
         * @param {string} options.folder - The tests folder.
         * @param {string} [options.expression] - Optional pytest -k expression.
         * @param {object} [options.interpreter] - The chosen interpreter ({ path, ... }).
         * @returns {Promise<object>} { folderPath, expression, tests, warnings, command } or { ..., error }.
         */
        findTests({ folder, expression = '', interpreter = null }) {
            return globalThis.pytestBackend.findTests({
                folderPath: folder,
                expression,
                pythonPath: interpreter && interpreter.path
            });
        }

        /**
         * Returns the logical CPU count (used to size the parallel-run worker pool).
         *
         * @returns {Promise<number>} The number of logical CPUs.
         */
        getCpuCount() {
            return globalThis.pytestBackend.getCpuCount();
        }

        /**
         * Runs the given tests, streaming live events while the run is in flight.
         *
         * Behavior:
         * - Subscribes to run events filtered by `runId`, routing them to the
         *   callbacks, and unsubscribes when the run resolves.
         *
         * @param {object} options - Run options.
         * @param {string} options.rootdir - The pytest rootdir to run from (node ids are relative to it).
         * @param {string[]} options.tests - The (unique) test ids to run.
         * @param {object} [options.interpreter] - The chosen interpreter ({ path, ... }).
         * @param {boolean} [options.parallel] - Whether to request xdist (-n auto).
         * @param {string} [options.reportsFolder] - Where to drop the JUnit report.
         * @param {boolean} [options.allure] - Whether to collect Allure results (--alluredir).
         * @param {string} [options.allureFolder] - Where to drop the Allure results (--alluredir).
         * @param {number} options.runId - A unique id correlating events to this run.
         * @param {object} [callbacks] - { onStart(id), onTest(result), onLog(text, isStderr) }.
         * @returns {Promise<object>} The run summary { runId, tally, totalTime, failed, canceled, reportPath }.
         */
        invokeTests({ rootdir, tests, interpreter = null, parallel = false, reportsFolder = '',
            allure = true, allureFolder = '', runId }, { onStart, onTest, onLog } = {}) {
            // Dispatch a single backend event to the matching callback. Events for other runs
            // share this subscription, so ignore anything whose runId does not match this run.
            const onRunEvent = (event) => {
                if (event.runId !== runId) {
                    return;
                }

                if (event.type === 'start' && onStart) {
                    onStart(event.id);

                    return;
                }

                if (event.type === 'result' && onTest) {
                    onTest(event);

                    return;
                }

                if (event.type === 'log' && onLog) {
                    onLog(event.text, event.stderr);
                }
            };

            // Subscribe before the run starts so no early event is missed.
            const unsubscribe = globalThis.pytestBackend.onTestEvent(onRunEvent);

            // Always unsubscribe once the run settles (success or failure) to avoid leaking
            // the listener across runs.
            return globalThis.pytestBackend.invokeTests({
                rootdir,
                tests,
                pythonPath: interpreter && interpreter.path,
                parallel,
                reportsFolder,
                allure,
                allureFolder,
                runId
            }).finally(unsubscribe);
        }

        /**
         * Stops a running invocation by its run id.
         *
         * @param {number} runId - The run id.
         * @returns {Promise<boolean>} True when a process was signalled.
         */
        stopRun(runId) {
            return globalThis.pytestBackend.stopRun(runId);
        }
    }

    // Expose one shared client instance for the renderer to use.
    globalThis.testClient = new PytestClient();
})();
