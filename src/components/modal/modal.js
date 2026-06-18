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
 * Generates its own overlay DOM (appended to <body>) on construction. Pure DOM — no app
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

        // Shows the overlay with the given config and resolves once via OK/Cancel/overlay/keyboard.
        // `getOkResult()` returns the value to resolve with on OK, or NO_RESULT to keep it open.
        const runDialog = (config) => new Promise((resolve) => {
            const { title, message, confirmLabel, cancelLabel, showInput, defaultValue, getOkResult, cancelResult } = config;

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

            // Removes every per-dialog listener and hides the overlay (+ re-hides the input).
            const cleanup = () => {
                context.overlay.hidden = true;
                context.input.hidden = true;
                context.confirmButton.removeEventListener('click', onOk);
                context.cancelButton.removeEventListener('click', onCancel);
                context.overlay.removeEventListener('mousedown', onOverlay);
                document.removeEventListener('keydown', onKey);
            };

            // OK commits the result unless the dialog asks to stay open (empty prompt).
            const onOk = () => {
                const result = getOkResult();

                if (result === NO_RESULT) {
                    return;
                }

                cleanup();
                resolve(result);
            };

            const onCancel = () => {
                cleanup();
                resolve(cancelResult);
            };

            // A press on the backdrop (not the dialog) cancels.
            const onOverlay = (event) => {
                if (event.target === context.overlay) {
                    onCancel();
                }
            };

            const onKey = (event) => {
                if (event.key === 'Escape') {
                    onCancel();
                } else if (event.key === 'Enter') {
                    onOk();
                }
            };

            context.confirmButton.addEventListener('click', onOk);
            context.cancelButton.addEventListener('click', onCancel);
            context.overlay.addEventListener('mousedown', onOverlay);
            document.addEventListener('keydown', onKey);
        });

        // Confirm dialog: no text field; resolves boolean.
        const confirm = (options = {}) => {
            const { title, message, confirmLabel = 'Confirm', cancelLabel = 'Cancel' } = options;

            return runDialog({
                title,
                message,
                confirmLabel,
                cancelLabel,
                showInput: false,
                getOkResult: () => true,
                cancelResult: false
            });
        };

        // Prompt dialog: text field required non-empty; resolves the trimmed value or null.
        const prompt = (options = {}) => {
            const { title, message = '', defaultValue = '', confirmLabel = 'Save', cancelLabel = 'Cancel' } = options;

            return runDialog({
                title,
                message,
                confirmLabel,
                cancelLabel,
                showInput: true,
                defaultValue,
                getOkResult: () => {
                    const value = context.input.value.trim();

                    return value ? value : NO_RESULT;
                },
                cancelResult: null
            });
        };

        return { confirm, prompt };
    }

    // Expose the single public entry point on the window.
    window.newModal = newModal;
})();
