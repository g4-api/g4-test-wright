'use strict';

/*
 * Reusable interpreter picker: a trigger button whose dropdown lists discovered
 * Python interpreters and a "Browse..." action. Built on the shared dropdown base.
 *
 * Usage:
 *   const picker = newInterpreterPicker(trigger, { labelElement, onSelect, onBrowse });
 *   picker.refresh({ items, selected, busy, enabled, placeholder });
 *
 * The component owns the panel DOM, option rendering, and the trigger label; the app
 * owns the interpreter list/selection and reacts through onSelect/onBrowse. Pure DOM -
 * no app state. Styles live in interpreter-picker.css (+ dropdown.css).
 */
(function () {
    /**
     * Formats a short, human status for an interpreter (e.g. "Python 3.12 - pytest 9.0.3").
     *
     * @param {object} interpreter - The interpreter entry.
     * @returns {string} The status label, or "not runnable" / "no pytest" variants.
     *
     * @remarks
     * Compute-only: derives display text from one interpreter entry and mutates no state.
     */
    function getStatusText(interpreter) {
        if (!interpreter) {
            return '';
        }

        const isBroken = interpreter.broken;
        const isVersionMissing = !interpreter.version;

        if (isBroken || isVersionMissing) {
            return 'not runnable';
        }

        let pytestText = 'no pytest';

        if (interpreter.pytest) {
            pytestText = `pytest ${interpreter.pytest}`;
        }

        return `Python ${interpreter.version} - ${pytestText}`;
    }

    /**
     * Creates an interpreter picker around an existing trigger button.
     *
     * @param {HTMLElement} trigger - The host trigger button.
     * @param {object} options - Picker options.
     * @param {HTMLElement} options.labelElement - The element that shows the selected label.
     * @param {(interpreter: object) => void} options.onSelect - Called when an option is chosen.
     * @param {() => void} options.onBrowse - Called when "Browse..." is clicked.
     * @returns {{refresh: Function, open: Function, close: Function, isOpen: () => boolean}} The picker API.
     *
     * @remarks
     * Explicit context: owns the generated panel + a small render state object; never reads app globals.
     */
    function newInterpreterPicker(trigger, options) {
        const { labelElement, onSelect, onBrowse } = options;

        // Build the dropdown panel (options list + Browse action).
        const panel = document.createElement('div');
        panel.className = 'interp-panel';
        panel.innerHTML =
            '<div class="interp-options"></div>' +
            '<button type="button" class="interp-option interp-browse">' +
            '<span class="interp-name">Browse...</span>' +
            '<span class="interp-meta">choose a python executable</span>' +
            '</button>';

        // Shared render state + element refs.
        const context = {
            optionsBox: panel.querySelector('.interp-options'),
            items: [],
            selected: null,
            busy: false
        };

        // Render owns the current panel contents and promotes the selected interpreter so
        // reopening the dropdown keeps the user's active choice easy to find.
        const showOptions = () => {
            context.optionsBox.innerHTML = '';

            if (context.items.length === 0) {
                const empty = document.createElement('div');
                empty.className = 'interp-options-empty';
                empty.textContent = 'No interpreters found.';

                if (context.busy) {
                    empty.textContent = 'Scanning...';
                }
                context.optionsBox.appendChild(empty);

                return;
            }

            let ordered = context.items;

            if (context.selected) {
                ordered = [context.selected, ...context.items.filter((entry) => entry.path !== context.selected.path)];
            }

            ordered.forEach((interpreter) => {
                context.optionsBox.appendChild(newOptionRow(interpreter));
            });
        };

        // Build one interpreter option row. The click listener owns only selection for that
        // row: it closes the dropdown before notifying the app to avoid stale open UI.
        const newOptionRow = (interpreter) => {
            const isSelectionAvailable = !!context.selected;
            const isSelected = isSelectionAvailable && context.selected.path === interpreter.path;
            const isPytestAvailable = !interpreter.broken && !!interpreter.pytest;
            let statusClassName = 'warn';

            if (isPytestAvailable) {
                statusClassName = 'ok';
            }

            const row = document.createElement('button');
            row.type = 'button';
            row.className = 'interp-option';
            row.title = interpreter.path;

            row.classList.toggle('selected', isSelected);

            const nameSpan = document.createElement('span');
            nameSpan.className = 'interp-name';
            nameSpan.textContent = interpreter.name;

            const sourceSpan = document.createElement('span');
            sourceSpan.className = 'interp-src';
            sourceSpan.textContent = interpreter.source;
            nameSpan.appendChild(sourceSpan);

            const metaSpan = document.createElement('span');
            metaSpan.className = 'interp-meta';
            metaSpan.classList.add(statusClassName);
            metaSpan.textContent = getStatusText(interpreter);

            row.appendChild(nameSpan);
            row.appendChild(metaSpan);

            // Row selection closes the floating panel first so the app never sees stale menu UI.
            const onRowClick = () => {
                dropdown.close();
                onSelect(interpreter);
            };

            row.addEventListener('click', onRowClick);

            return row;
        };

        const dropdown = newDropdown({ trigger, panel, onOpen: showOptions });

        // Browse is an app-owned native-picker flow; this component closes its menu first
        // so the app can show native UI without an orphaned dropdown.
        const onBrowseClick = () => {
            dropdown.close();
            onBrowse();
        };

        panel.querySelector('.interp-browse').addEventListener('click', onBrowseClick);

        /**
         * Syncs the trigger label/title/disabled and (when open) the option list.
         *
         * @param {object} refreshOptions - Render config.
         * @param {Array<object>} refreshOptions.items - The interpreter list.
         * @param {object|null} refreshOptions.selected - The selected interpreter.
         * @param {boolean} refreshOptions.busy - Whether a scan is in progress.
         * @param {boolean} refreshOptions.enabled - Whether the trigger is enabled.
         * @param {string} refreshOptions.placeholder - The label when nothing is selected.
         */
        const refresh = (refreshOptions) => {
            context.items = refreshOptions.items || [];
            context.selected = refreshOptions.selected || null;
            context.busy = !!refreshOptions.busy;

            trigger.disabled = !refreshOptions.enabled;

            if (context.busy) {
                labelElement.textContent = 'Scanning interpreters...';
            } else if (context.selected) {
                labelElement.textContent = `${context.selected.name} - ${getStatusText(context.selected)}`;
            } else {
                labelElement.textContent = refreshOptions.placeholder;
            }

            let triggerTitle = '';

            if (context.selected) {
                triggerTitle = context.selected.path;
            }

            trigger.title = triggerTitle;

            if (dropdown.isOpen()) {
                showOptions();
            }
        };

        return { refresh, open: dropdown.open, close: dropdown.close, isOpen: dropdown.isOpen };
    }

    // Expose the single public entry point on the window.
    window.newInterpreterPicker = newInterpreterPicker;
})();
