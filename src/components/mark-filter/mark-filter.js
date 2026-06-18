'use strict';

/*
 * Reusable mark filter: a trigger button whose dropdown is a searchable multi-select
 * list of marks (name + count + checkbox). Built on the shared dropdown base.
 *
 * Usage:
 *   const filter = newMarkFilter(trigger, { labelElement, getItems, onToggle, onSelectAll, onClear });
 *   filter.refresh();   // re-read items, sync the trigger label + checked rows
 *
 * The component owns the panel DOM, search box, and option rendering; the app owns the
 * mark selection and reacts through the callbacks. getItems() returns the full mark list
 * (in display order) as [{ name, count, selected }]. Pure DOM — no app state. Styles live
 * in mark-filter.css (+ dropdown.css).
 */
(function () {
    /**
     * Creates a mark filter around an existing trigger button.
     *
     * @param {HTMLElement} trigger - The host trigger button.
     * @param {object} options - Filter options.
     * @param {HTMLElement} options.labelElement - The element that shows the trigger label.
     * @param {() => Array<{name: string, count: number, selected: boolean}>} options.getItems - Returns the full mark list.
     * @param {(mark: string) => void} options.onToggle - Called when a mark checkbox changes.
     * @param {(marks: string[]) => void} options.onSelectAll - Called with the visible mark names on "Select all".
     * @param {() => void} options.onClear - Called on "Clear".
     * @param {HTMLElement[]} [options.repositionTargets] - Extra scroll containers that reposition the panel.
     * @returns {{refresh: Function, open: Function, close: Function, isOpen: () => boolean}} The filter API.
     *
     * @remarks
     * Explicit context: owns the generated panel, the search text, and the latest item list; no app globals.
     */
    function newMarkFilter(trigger, options) {
        const { labelElement, getItems, onToggle, onSelectAll, onClear, repositionTargets = [] } = options;

        // Build the dropdown panel (search + actions + options list).
        const panel = document.createElement('div');
        panel.className = 'mark-panel';
        panel.innerHTML =
            '<input class="mark-search input" type="text" placeholder="Search marks..." />' +
            '<div class="mark-panel-actions">' +
            '<button type="button" class="mark-select-all btn btn-ghost btn-sm">Select all</button>' +
            '<button type="button" class="mark-clear btn btn-ghost btn-sm">Clear</button>' +
            '</div>' +
            '<div class="mark-options"></div>';

        const context = {
            searchInput: panel.querySelector('.mark-search'),
            optionsBox: panel.querySelector('.mark-options'),
            items: [],
            searchText: ''
        };

        // The items currently visible under the search query.
        const getVisibleItems = () => {
            const query = context.searchText.trim().toLowerCase();

            return context.items.filter((item) => !query || item.name.toLowerCase().includes(query));
        };

        // Builds one mark option row (checkbox + name + count).
        const newOptionRow = (item) => {
            const row = document.createElement('label');
            row.className = `mark-option${item.selected ? ' checked' : ''}`;
            row.dataset.mark = item.name;

            const checkbox = document.createElement('input');
            checkbox.type = 'checkbox';
            checkbox.checked = item.selected;

            const nameSpan = document.createElement('span');
            nameSpan.className = 'mark-option-name';
            nameSpan.textContent = item.name;

            const countSpan = document.createElement('span');
            countSpan.className = 'mark-option-count';
            countSpan.textContent = item.count;

            row.appendChild(checkbox);
            row.appendChild(nameSpan);
            row.appendChild(countSpan);
            checkbox.addEventListener('change', () => onToggle(item.name));

            return row;
        };

        // Full (re)build of the option rows; used on open and on every search change.
        const renderOptions = () => {
            const visible = getVisibleItems();
            context.optionsBox.innerHTML = '';

            if (visible.length === 0) {
                const empty = document.createElement('div');
                empty.className = 'mark-options-empty';
                empty.textContent = context.items.length === 0 ? 'No marks discovered.' : 'No marks match.';
                context.optionsBox.appendChild(empty);

                return;
            }

            visible.forEach((item) => context.optionsBox.appendChild(newOptionRow(item)));
        };

        // Sync checked state onto existing rows without reordering (after a toggle re-render).
        const syncChecked = () => {
            context.optionsBox.querySelectorAll('.mark-option').forEach((row) => {
                const item = context.items.find((candidate) => candidate.name === row.dataset.mark);
                const selected = item ? item.selected : false;

                row.classList.toggle('checked', selected);
                const checkbox = row.querySelector('input');

                if (checkbox) {
                    checkbox.checked = selected;
                }
            });
        };

        const dropdown = newDropdown({
            trigger,
            panel,
            repositionTargets,
            onOpen: () => {
                context.searchText = '';
                context.searchInput.value = '';
                context.items = getItems() || [];
                renderOptions();
                context.searchInput.focus();
            }
        });

        context.searchInput.addEventListener('input', (event) => {
            context.searchText = event.target.value;
            renderOptions();
        });

        panel.querySelector('.mark-select-all').addEventListener('click', () => {
            onSelectAll(getVisibleItems().map((item) => item.name));
        });

        panel.querySelector('.mark-clear').addEventListener('click', () => {
            onClear();
        });

        /**
         * Re-reads items, updates the trigger label/disabled, and (when open) syncs checked rows.
         *
         * @returns {void}
         */
        const refresh = () => {
            context.items = getItems() || [];

            const selectedCount = context.items.filter((item) => item.selected).length;
            const hasMarks = context.items.length > 0;

            trigger.disabled = !hasMarks;

            if (!hasMarks) {
                labelElement.textContent = 'No marks yet';
            } else if (selectedCount === 0) {
                labelElement.textContent = 'All marks';
            } else {
                labelElement.textContent = `${selectedCount} selected`;
            }

            if (dropdown.isOpen()) {
                syncChecked();
            }
        };

        return { refresh, open: dropdown.open, close: dropdown.close, isOpen: dropdown.isOpen };
    }

    // Expose the single public entry point on the window.
    window.newMarkFilter = newMarkFilter;
})();
