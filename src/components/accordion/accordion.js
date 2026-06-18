'use strict';

/*
 * Reusable vertical accordion (VSCode-style): a fixed-height column of collapsible
 * sections that share the remaining space by weight, with draggable sashes between
 * open neighbors. Binds to existing markup (sections keep their app content).
 *
 * Usage:
 *   const accordion = newAccordion({
 *     container, sections, sashes,
 *     isCollapsed, getWeight, setWeight, onToggle, onChange
 *   });
 *   accordion.refresh();      // reflect collapsed state + re-lay out
 *   accordion.applyLayout();  // re-size only (e.g. on container resize)
 *
 * The app owns the collapsed/weight state (read via getters, written via setters/onToggle);
 * the component owns sizing, sash drag, and collapse reflection. Pure DOM — no app globals.
 * Styles live in accordion.css.
 */
(function () {
    /**
     * Wires a weighted, collapsible accordion over existing section/sash elements.
     *
     * @param {object} options - Accordion options.
     * @param {HTMLElement} options.container - The fixed-height column that bounds the sections.
     * @param {Array<{id: string, element: HTMLElement, header: HTMLElement}>} options.sections - Sections, top-to-bottom.
     * @param {Array<{element: HTMLElement, above: string, below: string}>} options.sashes - Sashes between section pairs.
     * @param {number} [options.headerHeight] - Collapsed/section header height in px.
     * @param {number} [options.minOpen] - Minimum content-safe height for an open section.
     * @param {(id: string) => boolean} options.isCollapsed - Whether a section is collapsed.
     * @param {(id: string) => number} options.getWeight - A section's height weight.
     * @param {(id: string, weight: number) => void} options.setWeight - Stores a section's weight.
     * @param {(id: string) => void} options.onToggle - Called when a header is clicked.
     * @param {() => void} [options.onChange] - Called after a sash drag ends (for persistence).
     * @returns {{refresh: Function, applyLayout: Function}} The accordion API.
     *
     * @remarks
     * Explicit context: owns sizing + sash-drag listeners over the provided elements; reads/writes
     * collapsed/weight state only through the supplied callbacks.
     */
    function newAccordion(options) {
        const {
            container, sections, sashes, headerHeight = 46, minOpen = 120,
            isCollapsed, getWeight, setWeight, onToggle, onChange = () => {}
        } = options;

        const ids = sections.map((section) => section.id);
        const elementById = {};
        sections.forEach((section) => { elementById[section.id] = section.element; });

        const clamp = (value, min, max) => Math.min(Math.max(value, min), max);

        // Size sections to share the fixed container height: collapsed → header only; open
        // sections split the remainder by weight, each kept at a content-safe minimum.
        const applyLayout = () => {
            const panelHeight = container.clientHeight;

            if (panelHeight <= 0) {
                return;
            }

            const openIds = ids.filter((id) => !isCollapsed(id));
            const collapsedCount = ids.length - openIds.length;
            const available = panelHeight - collapsedCount * headerHeight;

            const heights = {};
            ids.forEach((id) => { heights[id] = headerHeight; });

            if (openIds.length === 1) {
                heights[openIds[0]] = available;
            } else if (openIds.length > 1) {
                const minEach = Math.min(minOpen, available / openIds.length);
                const weights = openIds.map((id) => Math.max(0.0001, getWeight(id) || 1));
                const weightSum = weights.reduce((sum, weight) => sum + weight, 0);

                // Proportional share; if any falls below the floor, carve the floor out first
                // and share only the remainder (keeps every open section usable).
                let shares = weights.map((weight) => (weight / weightSum) * available);

                if (shares.some((height) => height < minEach)) {
                    const remaining = available - minEach * openIds.length;
                    shares = weights.map((weight) => minEach + (weight / weightSum) * remaining);
                }

                openIds.forEach((id, index) => { heights[id] = shares[index]; });
            }

            ids.forEach((id) => { elementById[id].style.flexBasis = `${heights[id]}px`; });
        };

        // Reflect collapsed classes + sash visibility (a sash needs both neighbors open), then size.
        const refresh = () => {
            sections.forEach((section) => section.element.classList.toggle('collapsed', isCollapsed(section.id)));
            sashes.forEach((sash) => {
                sash.element.classList.toggle('visible', !isCollapsed(sash.above) && !isCollapsed(sash.below));
            });

            applyLayout();
        };

        // Drag move: re-split the pair's combined weight by the new boundary (others unchanged).
        const onSashMove = (sash, event) => {
            const aboveRect = elementById[sash.above].getBoundingClientRect();
            const belowRect = elementById[sash.below].getBoundingClientRect();
            const combinedHeight = aboveRect.height + belowRect.height;

            if (combinedHeight <= 0) {
                return;
            }

            const openCount = ids.filter((id) => !isCollapsed(id)).length;
            const minEach = Math.min(minOpen, combinedHeight / 2, container.clientHeight / openCount);
            const newAbove = clamp(event.clientY - aboveRect.top, minEach, combinedHeight - minEach);

            const combinedWeight = (getWeight(sash.above) || 1) + (getWeight(sash.below) || 1);
            const aboveWeight = combinedWeight * (newAbove / combinedHeight);
            setWeight(sash.above, aboveWeight);
            setWeight(sash.below, combinedWeight - aboveWeight);

            applyLayout();
        };

        // Wire a sash element for drag-resizing its two neighbors.
        const enableSashDrag = (sash) => {
            sash.element.addEventListener('mousedown', (event) => {
                event.preventDefault();
                sash.element.classList.add('dragging');
                document.body.style.userSelect = 'none';

                const move = (moveEvent) => onSashMove(sash, moveEvent);
                const stop = () => {
                    sash.element.classList.remove('dragging');
                    document.body.style.userSelect = '';
                    document.removeEventListener('mousemove', move);
                    document.removeEventListener('mouseup', stop);
                    onChange();
                };

                document.addEventListener('mousemove', move);
                document.addEventListener('mouseup', stop);
            });
        };

        sections.forEach((section) => section.header.addEventListener('click', () => onToggle(section.id)));
        sashes.forEach((sash) => enableSashDrag(sash));

        return { refresh, applyLayout };
    }

    // Expose the single public entry point on the window.
    window.newAccordion = newAccordion;
})();
