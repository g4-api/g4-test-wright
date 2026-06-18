'use strict';

/*
 * Reusable log console drawer: timestamped output lines with copy/clear tools.
 *
 * Usage:
 *   const consoleDrawer = newConsoleDrawer(host);
 *   consoleDrawer.log('Discovery started', 'info');
 *   consoleDrawer.clear();  consoleDrawer.copy();  consoleDrawer.scrollToEnd();
 *
 * Generates its head (title + Copy/Clear) and body inside the host element, preserving any
 * existing children (e.g. a resize handle). Open/close visibility and resizing stay with
 * the host's layout. Pure DOM - no app state. Styles live in console-drawer.css.
 */
(function () {
    /**
     * Returns the current local time as a zero-padded HH:MM:SS string.
     *
     * @returns {string} The formatted time.
     *
     * @remarks
     * Compute-only: derives a display timestamp from the current local Date and mutates no state.
     */
    function getTimestamp() {
        const date = new Date();
        const pad = (value) => String(value).padStart(2, '0');

        return `${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`;
    }

    /**
     * Builds the console head + body inside a host element and returns a log API.
     *
     * @param {HTMLElement} host - The drawer container to fill (existing children are kept).
     * @returns {{log: Function, clear: Function, copy: Function, scrollToEnd: Function}} The console API.
     *
     * @remarks
     * Explicit context: owns the generated body element + tool listeners; never reads app globals.
     */
    function newConsoleDrawer(host) {
        const head = document.createElement('div');
        head.className = 'console-head';
        head.innerHTML =
            '<span class="console-title">Console</span>' +
            '<div class="console-tools">' +
            '<button type="button" class="console-tool console-copy" title="Copy output">Copy</button>' +
            '<button type="button" class="console-tool console-clear" title="Clear output">Clear</button>' +
            '</div>';

        const body = document.createElement('div');
        body.className = 'console-body';

        host.appendChild(head);
        host.appendChild(body);

        // Jump to the newest line after append operations so the log stays tail-focused.
        const scrollToEnd = () => {
            body.scrollTop = body.scrollHeight;
        };

        // Append owns the generated line element and keeps scrolling behavior centralized.
        const log = (text, kind = '') => {
            const line = document.createElement('div');
            line.className = `con-line ${kind}`.trim();

            const time = document.createElement('span');
            time.className = 'con-time';
            time.textContent = `[${getTimestamp()}]`;

            line.appendChild(time);
            line.appendChild(document.createTextNode(text));
            body.appendChild(line);
            scrollToEnd();
        };

        // Clear removes all generated log lines without touching the drawer shell.
        const clearOutput = () => {
            body.innerHTML = '';
        };

        // Clipboard writes may fail outside secure contexts, so the user-visible result is
        // reported back into the same drawer instead of throwing into app code.
        const copyOutput = async () => {
            try {
                await navigator.clipboard.writeText(body.innerText);
                log('Console output copied to clipboard.', 'muted');
            } catch {
                log('Copy failed: clipboard unavailable.', 'warn');
            }
        };

        // Tool button clicks are owned by this component because it generated both buttons
        // and the body they mutate.
        head.querySelector('.console-copy').addEventListener('click', copyOutput);
        head.querySelector('.console-clear').addEventListener('click', clearOutput);

        return { log, clear: clearOutput, copy: copyOutput, scrollToEnd };
    }

    // Expose the single public entry point on the window.
    window.newConsoleDrawer = newConsoleDrawer;
})();
