'use strict';

/*
 * Renderer themed dialogs: thin wrappers over the shared modal component (modal.js).
 * The renderer keeps these named entry points so existing call sites stay unchanged.
 */

// Shared modal instance, built on first dialog use (after the DOM exists).
let appModal = null;

/**
 * Shows a themed confirm dialog and resolves with the user's choice.
 *
 * @param {object} options - Dialog options.
 * @param {string} options.title - The dialog title.
 * @param {string} options.message - The dialog body text.
 * @param {string} [options.confirmLabel] - The confirm button label.
 * @param {string} [options.cancelLabel] - The cancel button label.
 * @returns {Promise<boolean>} True when confirmed, false otherwise.
 */
function confirmDialog(options) {
    return getModal().confirm(options);
}

/**
 * Returns the shared modal component, creating it on first use.
 *
 * @returns {{confirm: Function, prompt: Function}} The modal instance.
 *
 * @remarks
 * Uses explicit module-level state (appModal) to keep a single overlay for the whole app.
 */
function getModal() {
    if (!appModal) {
        appModal = newModal();
    }

    return appModal;
}

/**
 * Shows a themed prompt dialog with a text field and resolves with the input.
 *
 * @param {object} options - Dialog options.
 * @param {string} options.title - The dialog title.
 * @param {string} [options.message] - The dialog body text.
 * @param {string} [options.defaultValue] - The initial input value.
 * @param {string} [options.confirmLabel] - The confirm button label.
 * @param {string} [options.cancelLabel] - The cancel button label.
 * @returns {Promise<string|null>} The entered text, or null when dismissed.
 */
function promptDialog(options) {
    return getModal().prompt(options);
}
