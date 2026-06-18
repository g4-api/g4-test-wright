'use strict';

/*
 * Renderer accordion integration: owns the section collapse state (state.collapsedSections)
 * and weights (state.accordionSizes) and feeds the accordion component (accordion.js), which
 * handles sizing, sash drag, and collapse reflection.
 */

/**
 * Expands the Reports accordion section so a fresh report is visible.
 *
 * Behavior:
 * - Does nothing when the right repository column is hidden (never forces a hidden
 *   column open) or when the section is already open (leaves the layout untouched).
 *
 * @returns {void}
 */
function openReportsSection() {
    // Only expand within a visible panel; don't reveal a column the user hid.
    if (!state.showRepo) {
        return;
    }

    // Already open → leave the layout exactly as the user has it.
    if (!state.collapsedSections.has('reports')) {
        return;
    }

    state.collapsedSections.delete('reports');
    showAccordion();
    requestSave();
}

/**
 * Re-reflects the accordion's collapsed state and re-lays out its sections.
 *
 * @returns {void}
 */
function showAccordion() {
    accordion?.refresh();
}

/**
 * Toggles an accordion section's collapsed state.
 *
 * @param {string} id - The section id ('plans' | 'reports' | 'allure').
 * @returns {void}
 */
function switchSection(id) {
    if (state.collapsedSections.has(id)) {
        state.collapsedSections.delete(id);
    } else {
        state.collapsedSections.add(id);
    }

    showAccordion();
    requestSave();
}

/**
 * Re-sizes the accordion sections (e.g. after the panel's height changes).
 *
 * @returns {void}
 */
function updateAccordionLayout() {
    accordion?.applyLayout();
}
