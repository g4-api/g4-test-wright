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
 * the host's layout. Pure DOM — no app state. Styles live in console-drawer.css.
 */
(function () {
    /**
     * Returns the current local time as a zero-padded HH:MM:SS string.
     *
     * @returns {string} The formatted time.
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

        // Jump to the newest line.
        const scrollToEnd = () => {
            body.scrollTop = body.scrollHeight;
        };

        // Appends a timestamped line with an optional kind class (info/pass/fail/warn/skip/muted).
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

        const clear = () => {
            body.innerHTML = '';
        };

        // Copies the output text to the clipboard and logs the outcome.
        const copy = async () => {
            try {
                await navigator.clipboard.writeText(body.innerText);
                log('Console output copied to clipboard.', 'muted');
            } catch {
                log('Copy failed: clipboard unavailable.', 'warn');
            }
        };

        head.querySelector('.console-copy').addEventListener('click', copy);
        head.querySelector('.console-clear').addEventListener('click', clear);

        return { log, clear, copy, scrollToEnd };
    }

    // Expose the single public entry point on the window.
    window.newConsoleDrawer = newConsoleDrawer;
})();
