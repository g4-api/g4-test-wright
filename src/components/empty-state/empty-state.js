'use strict';

/*
 * Reusable empty-state placeholder (icon + title + subtitle).
 *
 * Usage:  newEmptyState({ icon, title, subtitle }) -> HTMLElement
 *
 * Pure DOM — no app state. Styles live in empty-state.css.
 */
(function () {
    /**
     * Creates an empty-state placeholder element.
     *
     * @param {object} options - Placeholder content.
     * @param {string} [options.icon] - Icon HTML (inline SVG or entity).
     * @param {string} [options.title] - Heading text.
     * @param {string} [options.subtitle] - Supporting text.
     * @returns {HTMLElement} The detached empty-state element.
     *
     * @remarks
     * Compute-only: builds a detached element from its inputs and owns no shared state.
     */
    function newEmptyState(options = {}) {
        const { icon = '', title = '', subtitle = '' } = options;

        const root = document.createElement('div');
        root.className = 'empty';
        root.innerHTML =
            `<div class="empty-icon">${icon}</div>` +
            `<div class="empty-title">${title}</div>` +
            `<div class="empty-sub">${subtitle}</div>`;

        return root;
    }

    // Expose the single public entry point on the window.
    window.newEmptyState = newEmptyState;
})();
