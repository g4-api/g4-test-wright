'use strict';

/*
 * Reusable interpreter picker: a trigger button whose dropdown lists discovered
 * Python interpreters and a "Browse…" action. Built on the shared dropdown base.
 *
 * Usage:
 *   const picker = newInterpreterPicker(trigger, { labelElement, onSelect, onBrowse });
 *   picker.refresh({ items, selected, busy, enabled, placeholder });
 *
 * The component owns the panel DOM, option rendering, and the trigger label; the app
 * owns the interpreter list/selection and reacts through onSelect/onBrowse. Pure DOM —
 * no app state. Styles live in interpreter-picker.css (+ dropdown.css).
 */
(function () {
    /**
     * Formats a short, human status for an interpreter (e.g. "Python 3.12 · pytest 9.0.3").
     *
     * @param {object} interpreter - The interpreter entry.
     * @returns {string} The status label, or "not runnable" / "no pytest" variants.
     */
    function getStatusText(interpreter) {
        if (!interpreter) {
            return '';
        }

        if (interpreter.broken || !interpreter.version) {
            return 'not runnable';
        }

        const pytestText = interpreter.pytest ? `pytest ${interpreter.pytest}` : 'no pytest';

        return `Python ${interpreter.version} · ${pytestText}`;
    }

    /**
     * Creates an interpreter picker around an existing trigger button.
     *
     * @param {HTMLElement} trigger - The host trigger button.
     * @param {object} options - Picker options.
     * @param {HTMLElement} options.labelElement - The element that shows the selected label.
     * @param {(interpreter: object) => void} options.onSelect - Called when an option is chosen.
     * @param {() => void} options.onBrowse - Called when "Browse…" is clicked.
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
            '<span class="interp-name">Browse…</span>' +
            '<span class="interp-meta">choose a python executable</span>' +
            '</button>';

        // Shared render state + element refs.
        const context = {
            optionsBox: panel.querySelector('.interp-options'),
            items: [],
            selected: null,
            busy: false
        };

        // Renders the option rows from the current render state (selected promoted to top).
        const renderOptions = () => {
            context.optionsBox.innerHTML = '';

            if (context.items.length === 0) {
                const empty = document.createElement('div');
                empty.className = 'interp-options-empty';
                empty.textContent = context.busy ? 'Scanning…' : 'No interpreters found.';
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

        // Builds one interpreter option row (name + source chip + colored status).
        const newOptionRow = (interpreter) => {
            const isSelected = context.selected && context.selected.path === interpreter.path;
            const hasPytest = !interpreter.broken && interpreter.pytest;

            const row = document.createElement('button');
            row.type = 'button';
            row.className = `interp-option${isSelected ? ' selected' : ''}`;
            row.title = interpreter.path;

            const nameSpan = document.createElement('span');
            nameSpan.className = 'interp-name';
            nameSpan.textContent = interpreter.name;

            const sourceSpan = document.createElement('span');
            sourceSpan.className = 'interp-src';
            sourceSpan.textContent = interpreter.source;
            nameSpan.appendChild(sourceSpan);

            const metaSpan = document.createElement('span');
            metaSpan.className = `interp-meta ${hasPytest ? 'ok' : 'warn'}`;
            metaSpan.textContent = getStatusText(interpreter);

            row.appendChild(nameSpan);
            row.appendChild(metaSpan);
            row.addEventListener('click', () => {
                dropdown.close();
                onSelect(interpreter);
            });

            return row;
        };

        const dropdown = newDropdown({ trigger, panel, onOpen: renderOptions });

        // Browse runs the app's native-picker flow.
        panel.querySelector('.interp-browse').addEventListener('click', () => {
            dropdown.close();
            onBrowse();
        });

        /**
         * Syncs the trigger label/title/disabled and (when open) the option list.
         *
         * @param {object} config - Render config.
         * @param {Array<object>} config.items - The interpreter list.
         * @param {object|null} config.selected - The selected interpreter.
         * @param {boolean} config.busy - Whether a scan is in progress.
         * @param {boolean} config.enabled - Whether the trigger is enabled.
         * @param {string} config.placeholder - The label when nothing is selected.
         */
        const refresh = (config) => {
            context.items = config.items || [];
            context.selected = config.selected || null;
            context.busy = !!config.busy;

            trigger.disabled = !config.enabled;

            if (context.busy) {
                labelElement.textContent = 'Scanning interpreters…';
            } else if (context.selected) {
                labelElement.textContent = `${context.selected.name} — ${getStatusText(context.selected)}`;
            } else {
                labelElement.textContent = config.placeholder;
            }

            trigger.title = context.selected ? context.selected.path : '';

            if (dropdown.isOpen()) {
                renderOptions();
            }
        };

        return { refresh, open: dropdown.open, close: dropdown.close, isOpen: dropdown.isOpen };
    }

    // Expose the single public entry point on the window.
    window.newInterpreterPicker = newInterpreterPicker;
})();
