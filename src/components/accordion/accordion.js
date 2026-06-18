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
 * the component owns sizing, sash drag, and collapse reflection. Pure DOM - no app globals.
 * Styles live in accordion.css.
 */
(function () {
    // Default header height used when a section is collapsed to its clickable title row.
    const DEFAULT_HEADER_HEIGHT_PIXELS = 46;

    // Minimum open height that keeps section content usable during proportional resizing.
    const DEFAULT_MINIMUM_OPEN_HEIGHT_PIXELS = 120;

    // Keeps zero or missing weights from removing an open section from proportional layout.
    const MINIMUM_SECTION_WEIGHT = 0.0001;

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
            container, sections, sashes,
            headerHeight = DEFAULT_HEADER_HEIGHT_PIXELS,
            minOpen = DEFAULT_MINIMUM_OPEN_HEIGHT_PIXELS,
            isCollapsed, getWeight, setWeight, onToggle, onChange = () => {}
        } = options;

        const sectionIds = sections.map((section) => section.id);
        const elementById = {};

        // Index section elements by id so sizing code can update pairs without searching.
        sections.forEach((section) => {
            elementById[section.id] = section.element;
        });

        const getClampedValue = (value, minimum, maximum) => Math.min(Math.max(value, minimum), maximum);

        // Size sections to share the fixed container height: collapsed to header only; open
        // sections split the remainder by weight, each kept at a content-safe minimum.
        const applyLayout = () => {
            const panelHeight = container.clientHeight;

            if (panelHeight <= 0) {
                return;
            }

            const openSectionIds = sectionIds.filter((sectionId) => !isCollapsed(sectionId));
            const collapsedCount = sectionIds.length - openSectionIds.length;
            const availableHeight = panelHeight - collapsedCount * headerHeight;

            const heights = {};

            // Default every section to header height before assigning open-section space.
            sectionIds.forEach((sectionId) => {
                heights[sectionId] = headerHeight;
            });

            if (openSectionIds.length === 1) {
                heights[openSectionIds[0]] = availableHeight;
            } else if (openSectionIds.length > 1) {
                const minimumOpenHeight = Math.min(minOpen, availableHeight / openSectionIds.length);
                const weights = openSectionIds.map((sectionId) => {
                    let sectionWeight = getWeight(sectionId);

                    if (!sectionWeight) {
                        sectionWeight = 1;
                    }

                    return Math.max(MINIMUM_SECTION_WEIGHT, sectionWeight);
                });
                const weightSum = weights.reduce((sum, weight) => sum + weight, 0);

                // Proportional share; if any falls below the floor, carve the floor out first
                // and share only the remainder (keeps every open section usable).
                let shares = weights.map((weight) => (weight / weightSum) * availableHeight);

                if (shares.some((height) => height < minimumOpenHeight)) {
                    const remainingHeight = availableHeight - minimumOpenHeight * openSectionIds.length;
                    shares = weights.map((weight) => minimumOpenHeight + (weight / weightSum) * remainingHeight);
                }

                // Store each computed height on the matching open section id.
                openSectionIds.forEach((sectionId, index) => {
                    heights[sectionId] = shares[index];
                });
            }

            // Apply the final pixel basis values to the owned section elements.
            sectionIds.forEach((sectionId) => {
                elementById[sectionId].style.flexBasis = `${heights[sectionId]}px`;
            });
        };

        // Reflect collapsed classes + sash visibility (a sash needs both neighbors open), then size.
        const refresh = () => {
            // Reflect section collapsed state before deciding which sashes are visible.
            sections.forEach((section) => {
                section.element.classList.toggle('collapsed', isCollapsed(section.id));
            });

            sashes.forEach((sash) => {
                const isAboveOpen = !isCollapsed(sash.above);
                const isBelowOpen = !isCollapsed(sash.below);

                sash.element.classList.toggle('visible', isAboveOpen && isBelowOpen);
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

            const openSectionCount = sectionIds.filter((sectionId) => !isCollapsed(sectionId)).length;
            const minimumEachHeight = Math.min(minOpen, combinedHeight / 2, container.clientHeight / openSectionCount);
            const newAboveHeight = getClampedValue(
                event.clientY - aboveRect.top,
                minimumEachHeight,
                combinedHeight - minimumEachHeight
            );

            let aboveCurrentWeight = getWeight(sash.above);
            let belowCurrentWeight = getWeight(sash.below);

            if (!aboveCurrentWeight) {
                aboveCurrentWeight = 1;
            }

            if (!belowCurrentWeight) {
                belowCurrentWeight = 1;
            }

            const combinedWeight = aboveCurrentWeight + belowCurrentWeight;
            const aboveWeight = combinedWeight * (newAboveHeight / combinedHeight);

            setWeight(sash.above, aboveWeight);
            setWeight(sash.below, combinedWeight - aboveWeight);

            applyLayout();
        };

        // Wire a sash element for drag-resizing its two neighbors.
        const enableSashDrag = (sash) => {
            // Start captures document-level listeners so the drag keeps resizing even if
            // the pointer leaves the narrow sash before mouseup.
            const onSashMouseDown = (event) => {
                event.preventDefault();

                sash.element.classList.add('dragging');
                document.body.style.userSelect = 'none';

                // Move owns only live boundary updates; persistence waits for mouseup so
                // callers do not save every intermediate pixel during the gesture.
                const onDocumentMouseMove = (moveEvent) => onSashMove(sash, moveEvent);

                // Stop releases temporary document listeners, restores selectable text, and
                // tells the app that the final weights are ready to persist.
                const onDocumentMouseUp = () => {
                    sash.element.classList.remove('dragging');
                    document.body.style.userSelect = '';
                    document.removeEventListener('mousemove', onDocumentMouseMove);
                    document.removeEventListener('mouseup', onDocumentMouseUp);
                    onChange();
                };

                document.addEventListener('mousemove', onDocumentMouseMove);
                document.addEventListener('mouseup', onDocumentMouseUp);
            };

            sash.element.addEventListener('mousedown', onSashMouseDown);
        };

        // Header clicks are owned by the app: this component only forwards the section id
        // and then expects refresh() to reflect the updated collapsed state.
        sections.forEach((section) => {
            section.header.addEventListener('click', () => onToggle(section.id));
        });

        // Wire every configured sash to document-level drag listeners.
        sashes.forEach((sash) => enableSashDrag(sash));

        return { refresh, applyLayout };
    }

    // Expose the single public entry point on the window.
    window.newAccordion = newAccordion;
})();
