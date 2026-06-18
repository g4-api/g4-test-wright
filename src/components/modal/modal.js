'use strict';

/*
 * Reusable themed modal: confirm + prompt dialogs.
 *
 * Usage:
 *   const modal = newModal();
 *   const ok    = await modal.confirm({ title, message, confirmLabel, cancelLabel });
 *   const text  = await modal.prompt({ title, message, defaultValue, confirmLabel, cancelLabel });
 *
 * - confirm() resolves true on OK/Enter, false on Cancel/Escape/overlay click.
 * - prompt() resolves the trimmed input on OK/Enter, or null when dismissed; OK/Enter
 *   do nothing while the field is empty.
 *
 * Generates its own overlay DOM (appended to <body>) on construction. Pure DOM - no app
 * state. Styles live in modal.css.
 */
(function () {
    // Sentinel meaning "keep the dialog open" (e.g. prompt with an empty field).
    const NO_RESULT = Symbol('no-result');

    /**
     * Creates a themed modal instance with confirm/prompt dialogs.
     *
     * @returns {{confirm: (options?: object) => Promise<boolean>, prompt: (options?: object) => Promise<string|null>}} The modal API.
     *
     * @remarks
     * Explicit context: builds and owns the overlay DOM + per-dialog listeners through a shared
     * context object; it never reads app globals.
     */
    function newModal() {
        // Build the overlay once and attach it to the document body.
        const overlay = document.createElement('div');
        overlay.className = 'modal-overlay';
        overlay.hidden = true;
        overlay.innerHTML =
            '<div class="modal" role="dialog" aria-modal="true">' +
            '<h3 class="modal-title"></h3>' +
            '<p class="modal-message"></p>' +
            '<input class="modal-input" type="text" autocomplete="off" spellcheck="false" hidden>' +
            '<div class="modal-actions">' +
            '<button type="button" class="btn btn-ghost"></button>' +
            '<button type="button" class="btn btn-primary"></button>' +
            '</div></div>';

        document.body.appendChild(overlay);

        // Shared element refs every dialog reuses.
        const context = {
            overlay,
            dialog: overlay.querySelector('.modal'),
            title: overlay.querySelector('.modal-title'),
            message: overlay.querySelector('.modal-message'),
            input: overlay.querySelector('.modal-input'),
            cancelButton: overlay.querySelector('.btn-ghost'),
            confirmButton: overlay.querySelector('.btn-primary')
        };

        /**
         * Shows one modal dialog and resolves once through confirm, cancel, backdrop, or keyboard.
         *
         * @param {object} dialogOptions - Dialog rendering and result callbacks.
         * @returns {Promise<*>} The resolved dialog result.
         *
         * @remarks
         * Uses explicit context because each dialog run mutates shared DOM and owns temporary
         * listeners that must be removed before the promise resolves.
         */
        const invokeDialog = (dialogOptions) => new Promise((resolve) => {
            const { title, message, confirmLabel, cancelLabel, showInput, defaultValue, getOkResult, stopResult } = dialogOptions;

            context.title.textContent = title;
            context.message.textContent = message;
            context.confirmButton.textContent = confirmLabel;
            context.cancelButton.textContent = cancelLabel;
            context.dialog.setAttribute('aria-label', title);
            context.input.hidden = !showInput;

            if (showInput) {
                context.input.value = defaultValue;
            }

            context.overlay.hidden = false;

            if (showInput) {
                context.input.focus();
                context.input.select();
            } else {
                context.confirmButton.focus();
            }

            // Cleanup owns the full per-dialog teardown path so every exit route removes
            // exactly the listeners installed for this promise.
            const clearDialogListeners = () => {
                context.overlay.hidden = true;
                context.input.hidden = true;
                context.confirmButton.removeEventListener('click', onOkClick);
                context.cancelButton.removeEventListener('click', onStopClick);
                context.overlay.removeEventListener('mousedown', onOverlay);
                document.removeEventListener('keydown', onKey);
            };

            // OK commits the result unless the dialog asks to stay open, such as an empty prompt.
            const onOkClick = () => {
                const result = getOkResult();

                if (result === NO_RESULT) {
                    return;
                }

                clearDialogListeners();
                resolve(result);
            };

            // Cancel is shared by the Cancel button, Escape, and backdrop dismissal.
            const onStopClick = () => {
                clearDialogListeners();
                resolve(stopResult);
            };

            // Backdrop mousedown cancels only when the press starts on the overlay itself,
            // preserving normal text selection and clicks inside the dialog.
            const onOverlay = (event) => {
                if (event.target === context.overlay) {
                    onStopClick();
                }
            };

            // Keyboard ownership is limited to the active dialog: Escape cancels and Enter
            // follows the same validation path as the primary button.
            const onKey = (event) => {
                const isEscapeKey = event.key === 'Escape';
                const isEnterKey = event.key === 'Enter';

                if (isEscapeKey) {
                    onStopClick();
                } else if (isEnterKey) {
                    onOkClick();
                }
            };

            context.confirmButton.addEventListener('click', onOkClick);
            context.cancelButton.addEventListener('click', onStopClick);
            context.overlay.addEventListener('mousedown', onOverlay);
            document.addEventListener('keydown', onKey);
        });

        // Confirm dialog: no text field; resolves boolean.
        const confirm = (options = {}) => {
            const { title, message, confirmLabel = 'Confirm', cancelLabel = 'Cancel' } = options;

            const getConfirmResult = () => true;

            return invokeDialog({
                title,
                message,
                confirmLabel,
                cancelLabel,
                showInput: false,
                getOkResult: getConfirmResult,
                stopResult: false
            });
        };

        // Prompt dialog: text field required non-empty; resolves the trimmed value or null.
        const prompt = (options = {}) => {
            const { title, message = '', defaultValue = '', confirmLabel = 'Save', cancelLabel = 'Cancel' } = options;

            const getPromptResult = () => {
                const value = context.input.value.trim();

                if (!value) {
                    return NO_RESULT;
                }

                return value;
            };

            return invokeDialog({
                title,
                message,
                confirmLabel,
                cancelLabel,
                showInput: true,
                defaultValue,
                getOkResult: getPromptResult,
                stopResult: null
            });
        };

        return { confirm, prompt };
    }

    // Expose the single public entry point on the window.
    window.newModal = newModal;
})();
