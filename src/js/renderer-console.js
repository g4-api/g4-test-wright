'use strict';

/*
 * Renderer console integration: the app-side logging wrapper plus open/unread state over
 * the console-drawer component (console-drawer.js). The component owns the log body and
 * Copy/Clear tools; the app owns visibility, the unread flag, persistence, and resizing.
 */

/**
 * Reflects the console open/unread state across the drawer, toggle, unread dot, and edge handle.
 *
 * @returns {void}
 */
function showConsoleState() {
    elements['console-drawer'].hidden = !state.consoleOpen;
    elements['console-toggle'].classList.toggle('active', state.consoleOpen);

    const isUnreadHidden = state.consoleOpen || !state.consoleUnread;

    elements['console-unread'].hidden = isUnreadHidden;

    if (elements['edge-console']) {
        elements['edge-console'].classList.toggle('visible', !state.consoleOpen);
    }
}

/**
 * Toggles the console drawer open/closed.
 *
 * Behavior:
 * - When opening, clears the unread flag and jumps to the latest output.
 *
 * @returns {void}
 */
function switchConsole() {
    state.consoleOpen = !state.consoleOpen;

    if (state.consoleOpen) {
        state.consoleUnread = false;
        consoleDrawer.scrollToEnd();
    }

    showConsoleState();
    requestSave();
}

/**
 * Appends a timestamped line to the console and flags unread when the drawer is collapsed.
 *
 * @param {string} text - The message text.
 * @param {string} [kind] - Optional console line kind/class (info/fail/warn/muted).
 * @returns {void}
 */
function writeLog(text, kind = '') {
    if (!consoleDrawer) {
        return;
    }

    consoleDrawer.log(text, kind);

    // Surface an unread indicator when output arrives while collapsed.
    if (!state.consoleOpen) {
        state.consoleUnread = true;
        showConsoleState();
    }
}
