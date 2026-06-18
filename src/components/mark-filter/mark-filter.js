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
 * (in display order) as [{ name, count, selected }]. Pure DOM - no app state. Styles live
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

        // Derive the visible rows from the latest app-owned item list and this
        // component's search text; it does not mutate either source.
        const getVisibleItems = () => {
            const query = context.searchText.trim().toLowerCase();

            return context.items.filter((item) => {
                const isSearchEmpty = !query;
                const isNameMatching = item.name.toLowerCase().includes(query);

                return isSearchEmpty || isNameMatching;
            });
        };

        // Build one mark option row. The checkbox change is forwarded to the app,
        // which owns the selected state and later calls refresh() to reflect it.
        const newOptionRow = (item) => {
            const row = document.createElement('label');
            row.className = 'mark-option';
            row.dataset.mark = item.name;

            row.classList.toggle('checked', item.selected);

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

            // Checkbox changes are routed to the app, which owns the selected mark set.
            const onCheckboxChange = () => onToggle(item.name);

            checkbox.addEventListener('change', onCheckboxChange);

            return row;
        };

        // Full rebuild owns the list DOM after open/search changes while preserving the
        // app-owned selection data in context.items.
        const showOptions = () => {
            const visible = getVisibleItems();
            context.optionsBox.innerHTML = '';

            if (visible.length === 0) {
                const empty = document.createElement('div');
                empty.className = 'mark-options-empty';
                const isMarkListEmpty = context.items.length === 0;
                let emptyText = 'No marks match.';

                if (isMarkListEmpty) {
                    emptyText = 'No marks discovered.';
                }

                empty.textContent = emptyText;
                context.optionsBox.appendChild(empty);

                return;
            }

            visible.forEach((item) => {
                context.optionsBox.appendChild(newOptionRow(item));
            });
        };

        // Sync checked state onto existing rows without reordering, so a toggle refresh
        // preserves the user's current search result order and scroll position.
        const updateCheckedRows = () => {
            context.optionsBox.querySelectorAll('.mark-option').forEach((row) => {
                const item = context.items.find((candidate) => candidate.name === row.dataset.mark);
                let isSelected = false;

                if (item) {
                    isSelected = item.selected;
                }

                row.classList.toggle('checked', isSelected);
                const checkbox = row.querySelector('input');

                if (checkbox) {
                    checkbox.checked = isSelected;
                }
            });
        };

        const dropdown = newDropdown({
            trigger,
            panel,
            repositionTargets,
            onOpen: () => {
                // Opening starts a fresh search session over the latest app-owned marks.
                context.searchText = '';
                context.searchInput.value = '';
                context.items = getItems() || [];
                showOptions();
                context.searchInput.focus();
            }
        });

        // Search input owns only local filtering text; selection state remains with the app.
        const onSearchInput = (event) => {
            context.searchText = event.target.value;
            showOptions();
        };

        context.searchInput.addEventListener('input', onSearchInput);

        // Select-all applies to the currently visible search result set, not hidden marks.
        const onSelectAllClick = () => {
            onSelectAll(getVisibleItems().map((item) => item.name));
        };

        // Clear is forwarded to the app because the component does not own selected state.
        const onClearClick = () => {
            onClear();
        };

        panel.querySelector('.mark-select-all').addEventListener('click', onSelectAllClick);
        panel.querySelector('.mark-clear').addEventListener('click', onClearClick);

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
                updateCheckedRows();
            }
        };

        return { refresh, open: dropdown.open, close: dropdown.close, isOpen: dropdown.isOpen };
    }

    // Expose the single public entry point on the window.
    window.newMarkFilter = newMarkFilter;
})();
