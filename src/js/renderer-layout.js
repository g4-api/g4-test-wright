'use strict';

/*
 * Renderer layout: resizable panels, splits, drawer, edge handles, and wiring.
 */

// Defines sidebar width limits so navigation remains usable while resizing.
const SIDEBAR_WIDTH_BOUNDS = { minimum: 270, maximum: 460 };

// Defines repository width limits so saved plan/report names remain readable.
const REPOSITORY_WIDTH_BOUNDS = { minimum: 250, maximum: 460 };

// Requires a deliberate drag beyond minimum width/height before collapsing a panel.
const COLLAPSE_OVERSHOOT_PIXELS = 40;

// Keeps each Tree/Plan pane wide enough so plan rows do not wrap or break.
const SPLIT_PANE_MINIMUM_WIDTH_PIXELS = 340;

// Keeps the console drawer usable when restored from a collapsed state.
const DRAWER_MINIMUM_HEIGHT_PIXELS = 120;

// Reserves fixed vertical space for the status bar in drawer height calculations.
const STATUS_BAR_HEIGHT_PIXELS = 34;

// Width of splitter tracks between resizable panes.
const RESIZER_TRACK_WIDTH_PIXELS = 5;

// Threshold that distinguishes a pure edge-handle click from a resize drag.
const EDGE_HANDLE_DRAG_THRESHOLD_PIXELS = 3;

// Allows the console drawer to occupy most, but not all, of the viewport height.
const DRAWER_MAXIMUM_HEIGHT_RATIO = 0.85;

// Smallest Tree+Plan area that still fits both panes at the configured floor.
const MAIN_MINIMUM_WIDTH_PIXELS = 2 * SPLIT_PANE_MINIMUM_WIDTH_PIXELS + RESIZER_TRACK_WIDTH_PIXELS;

/**
 * Makes a resizer element draggable, invoking onMove during the drag.
 *
 * @param {HTMLElement} resizer - The drag handle.
 * @param {Function} onMove - Called with each mousemove event.
 * @returns {void}
 *
 * @remarks
 * Uses explicit DOM event state because each mousedown owns temporary document-level
 * mousemove/mouseup listeners until the resize gesture completes.
 */
function enableDraggable(resizer, onMove) {
    // Start captures document-level listeners so resizing continues even when the
    // pointer leaves the narrow resizer track.
    const onResizerMouseDown = (event) => {
        event.preventDefault();

        resizer.classList.add('dragging');
        document.body.style.userSelect = 'none';

        // Move owns only live sizing updates; save is delayed until mouseup so
        // persistence receives the final size rather than every intermediate pixel.
        const onDocumentMouseMove = (moveEvent) => onMove(moveEvent);

        // Stop restores selection, removes temporary document listeners, and persists
        // the final geometry after the gesture completes.
        const onDocumentMouseUp = () => {
            resizer.classList.remove('dragging');
            document.body.style.userSelect = '';
            document.removeEventListener('mousemove', onDocumentMouseMove);
            document.removeEventListener('mouseup', onDocumentMouseUp);
            requestSave();
        };

        document.addEventListener('mousemove', onDocumentMouseMove);
        document.addEventListener('mouseup', onDocumentMouseUp);
    };

    resizer.addEventListener('mousedown', onResizerMouseDown);
}

/**
 * Wires an edge handle that supports click-to-reopen and drag-to-resize.
 *
 * @param {HTMLElement} handle - The edge handle element.
 * @param {Function} onMove - Called with each move event while dragging.
 * @param {Function} onReopen - Called on a pure click with no drag.
 * @returns {void}
 *
 * @remarks
 * Uses explicit DOM event state because each mousedown owns the pointer origin and
 * temporary document listeners used to classify click versus drag.
 */
function enableEdgeHandle(handle, onMove, onReopen) {
    // Start captures the origin used to distinguish a click-to-reopen from a drag resize.
    const onHandleMouseDown = (event) => {
        event.preventDefault();

        document.body.style.userSelect = 'none';

        const start = { x: event.clientX, y: event.clientY };
        let isMoved = false;

        // Move upgrades the interaction to a resize only after the threshold is crossed;
        // tiny pointer jitter keeps the gesture classified as a reopen click.
        const onDocumentMouseMove = (moveEvent) => {
            const isDeltaX = Math.abs(moveEvent.clientX - start.x) > EDGE_HANDLE_DRAG_THRESHOLD_PIXELS;
            const isDeltaY = Math.abs(moveEvent.clientY - start.y) > EDGE_HANDLE_DRAG_THRESHOLD_PIXELS;
            const isDragThresholdReached = isDeltaX || isDeltaY;

            if (!isMoved && isDragThresholdReached) {
                isMoved = true;
            }

            if (isMoved) {
                onMove(moveEvent);
            }
        };

        // Stop removes the document listeners and makes the final click-vs-drag decision.
        const onDocumentMouseUp = () => {
            document.body.style.userSelect = '';
            document.removeEventListener('mousemove', onDocumentMouseMove);
            document.removeEventListener('mouseup', onDocumentMouseUp);

            if (!isMoved) {
                onReopen();
            }

            requestSave();
        };

        document.addEventListener('mousemove', onDocumentMouseMove);
        document.addEventListener('mouseup', onDocumentMouseUp);
    };

    handle.addEventListener('mousedown', onHandleMouseDown);
}

/**
 * Returns the body container's current width.
 *
 * @returns {number} The width in pixels.
 *
 * @remarks
 * Uses explicit DOM context because the layout calculation depends on the current
 * rendered body width.
 */
function getBodyWidth() {
    return document.querySelector('.body').clientWidth;
}

/**
 * Returns the widest the repository panel may be while keeping Tree+Plan usable.
 *
 * @returns {number} The maximum repository width in pixels.
 *
 * @remarks
 * Uses explicit renderer state because visible panels consume fixed grid tracks that
 * constrain the remaining Tree+Plan area.
 */
function getRepoMax() {
    const sidebarFixedWidth = state.showSidebar
        ? runtime.uiSidebarW + RESIZER_TRACK_WIDTH_PIXELS
        : 0;

    return Math.min(
        REPOSITORY_WIDTH_BOUNDS.maximum,
        getBodyWidth() - MAIN_MINIMUM_WIDTH_PIXELS - sidebarFixedWidth - RESIZER_TRACK_WIDTH_PIXELS
    );
}

/**
 * Returns the widest the sidebar may be while keeping Tree+Plan usable.
 *
 * @returns {number} The maximum sidebar width in pixels.
 *
 * @remarks
 * Uses explicit renderer state because visible panels consume fixed grid tracks that
 * constrain the remaining Tree+Plan area.
 */
function getSidebarMax() {
    let repositoryFixedWidth = 0;

    if (state.showRepo) {
        repositoryFixedWidth = runtime.uiRepoW + RESIZER_TRACK_WIDTH_PIXELS;
    }

    return Math.min(
        SIDEBAR_WIDTH_BOUNDS.maximum,
        getBodyWidth() - MAIN_MINIMUM_WIDTH_PIXELS - repositoryFixedWidth - RESIZER_TRACK_WIDTH_PIXELS
    );
}

/**
 * On window resize, shrinks side panels if they would make Tree+Plan unusable.
 *
 * @returns {void}
 *
 * @remarks
 * Uses explicit renderer state because it clamps persisted panel widths to the currently
 * available viewport and mutates layout state when needed.
 */
function limitPanelsToArea() {
    let isChanged = false;

    if (state.showSidebar) {
        const maximum = Math.max(SIDEBAR_WIDTH_BOUNDS.minimum, getSidebarMax());

        if (runtime.uiSidebarW > maximum) {
            runtime.uiSidebarW = maximum;
            isChanged = true;
        }
    }

    if (state.showRepo) {
        const maximum = Math.max(REPOSITORY_WIDTH_BOUNDS.minimum, getRepoMax());

        if (runtime.uiRepoW > maximum) {
            runtime.uiRepoW = maximum;
            isChanged = true;
        }
    }

    if (isChanged) {
        updateBodyGrid();
    }
}

/**
 * Wires all resizers, edge handles, and the window-resize fit-up.
 *
 * @returns {void}
 *
 * @remarks
 * Uses explicit renderer context because it attaches persistent layout event listeners
 * to global UI elements and routes every gesture into shared layout state.
 */
function registerResizers() {
    const mainSplit = document.querySelector('.main-split');

    // Sidebar drag uses clientX as the sidebar's right edge and may collapse past minimum.
    enableDraggable(elements['resizer-left'], (event) => resizeSidebar(event.clientX));

    // Repository drag is measured from the right viewport edge and may collapse past minimum.
    enableDraggable(elements['resizer-right'], (event) => resizeRepo(event.clientX));

    // Collapsed edge handles reopen on click or resize live after a real drag threshold.
    enableEdgeHandle(elements['edge-sidebar'], (event) => resizeSidebar(event.clientX), () => {
        state.showSidebar = true;
        updateBodyGrid();
        showLayoutToggles();
    });

    enableEdgeHandle(elements['edge-repo'], (event) => resizeRepo(event.clientX), () => {
        state.showRepo = true;
        updateBodyGrid();
        showLayoutToggles();
    });

    enableEdgeHandle(elements['edge-console'], (event) => resizeDrawer(event.clientY), () => {
        state.consoleOpen = true;
        showConsoleState();
    });

    // Drawer drag uses clientY because the console grows upward from above the status bar.
    enableDraggable(elements['drawer-resizer'], (event) => resizeDrawer(event.clientY));

    // Tree/Plan split stores the raw left-pane width; updateSplitGrid applies the floor.
    enableDraggable(elements['pane-resizer'], (event) => {
        runtime.uiSplitTreeW = event.clientX - mainSplit.getBoundingClientRect().left;
        updateSplitGrid();
    });

    // Window resize can invalidate persisted panel widths, split floors, and accordion heights.
    window.addEventListener('resize', () => {
        limitPanelsToArea();
        updateSplitGrid();
        updateAccordionLayout();
    });
}

/**
 * Resizes the console drawer and collapses it when dragged past minimum by the overshoot.
 *
 * @param {number} pointerY - The pointer's Y coordinate.
 * @returns {void}
 *
 * @remarks
 * Uses explicit renderer state because the drag mutates console visibility, persisted
 * drawer height, and the drawer element's inline height.
 */
function resizeDrawer(pointerY) {
    const drawerBottom = window.innerHeight - STATUS_BAR_HEIGHT_PIXELS;
    const maximumHeight = Math.round(window.innerHeight * DRAWER_MAXIMUM_HEIGHT_RATIO);
    const height = drawerBottom - pointerY;

    if (height < DRAWER_MINIMUM_HEIGHT_PIXELS - COLLAPSE_OVERSHOOT_PIXELS) {
        state.consoleOpen = false;
    } else {
        state.consoleOpen = true;
        runtime.consoleHeightPx = limitNumber(height, DRAWER_MINIMUM_HEIGHT_PIXELS, maximumHeight);
        elements['console-drawer'].style.height = `${runtime.consoleHeightPx}px`;
    }

    showConsoleState();
}

/**
 * Resizes the repository panel and collapses it when dragged past minimum by the overshoot.
 *
 * @param {number} pointerX - The pointer's X coordinate.
 * @returns {void}
 *
 * @remarks
 * Uses explicit renderer state because the drag mutates repository visibility and
 * persisted repository width before updating the grid.
 */
function resizeRepo(pointerX) {
    const width = window.innerWidth - pointerX;

    if (width < REPOSITORY_WIDTH_BOUNDS.minimum - COLLAPSE_OVERSHOOT_PIXELS) {
        state.showRepo = false;
    } else {
        state.showRepo = true;
        runtime.uiRepoW = limitNumber(
            width,
            REPOSITORY_WIDTH_BOUNDS.minimum,
            Math.max(REPOSITORY_WIDTH_BOUNDS.minimum, getRepoMax())
        );
    }

    updateBodyGrid();
    showLayoutToggles();
}

/**
 * Resizes the sidebar and collapses it when dragged past minimum by the overshoot.
 *
 * @param {number} pointerX - The pointer's X coordinate, matching the sidebar's right edge.
 * @returns {void}
 *
 * @remarks
 * Uses explicit renderer state because the drag mutates sidebar visibility and persisted
 * sidebar width before updating the grid.
 */
function resizeSidebar(pointerX) {
    if (pointerX < SIDEBAR_WIDTH_BOUNDS.minimum - COLLAPSE_OVERSHOOT_PIXELS) {
        state.showSidebar = false;
    } else {
        state.showSidebar = true;
        runtime.uiSidebarW = limitNumber(
            pointerX,
            SIDEBAR_WIDTH_BOUNDS.minimum,
            Math.max(SIDEBAR_WIDTH_BOUNDS.minimum, getSidebarMax())
        );
    }

    updateBodyGrid();
    showLayoutToggles();
}

/**
 * Reflects the sidebar/repository visibility on their status-bar toggle buttons.
 *
 * @returns {void}
 *
 * @remarks
 * Uses explicit renderer state because the toggle buttons mirror panel visibility owned
 * by the shared layout state.
 */
function showLayoutToggles() {
    elements['toggle-sidebar'].classList.toggle('active', state.showSidebar);
    elements['toggle-repo'].classList.toggle('active', state.showRepo);

    // Console button state is driven by showConsoleState because it also owns unread state.
}

/**
 * Toggles the repository panel's visibility.
 *
 * @returns {void}
 *
 * @remarks
 * Uses explicit renderer state because this command mutates panel visibility, grid layout,
 * toggle styling, and persisted layout data.
 */
function switchRepo() {
    state.showRepo = !state.showRepo;
    updateBodyGrid();
    showLayoutToggles();
    requestSave();
}

/**
 * Toggles the sidebar's visibility.
 *
 * @returns {void}
 *
 * @remarks
 * Uses explicit renderer state because this command mutates panel visibility, grid layout,
 * toggle styling, and persisted layout data.
 */
function switchSidebar() {
    state.showSidebar = !state.showSidebar;
    updateBodyGrid();
    showLayoutToggles();
    requestSave();
}

/**
 * Applies the body grid columns and panel collapse/edge-handle state.
 *
 * @returns {void}
 *
 * @remarks
 * Uses explicit renderer state because it reflects sidebar/repository visibility and
 * persisted widths onto DOM grid tracks, edge handles, split layout, and accordion height.
 */
function updateBodyGrid() {
    const sidebarTrack = state.showSidebar
        ? `${runtime.uiSidebarW}px ${RESIZER_TRACK_WIDTH_PIXELS}px`
        : '0px 0px';
    const repositoryTrack = state.showRepo
        ? `${RESIZER_TRACK_WIDTH_PIXELS}px ${runtime.uiRepoW}px`
        : '0px 0px';

    // Hidden side panels stay in the grid as zero-width tracks so column mapping never shifts.
    document.querySelector('.body').style.gridTemplateColumns = `${sidebarTrack} 1fr ${repositoryTrack}`;
    elements['sidebar'].classList.toggle('collapsed', !state.showSidebar);
    elements['repo'].classList.toggle('collapsed', !state.showRepo);

    if (elements['edge-sidebar']) {
        elements['edge-sidebar'].classList.toggle('visible', !state.showSidebar);
    }

    if (elements['edge-repo']) {
        elements['edge-repo'].classList.toggle('visible', !state.showRepo);
    }

    // Grid width changes can invalidate the split floor and accordion section heights.
    updateSplitGrid();
    updateAccordionLayout();
}

/**
 * Applies the Tree/Plan split while keeping each pane above its readable floor.
 *
 * @returns {void}
 *
 * @remarks
 * Uses explicit renderer state because it reads the persisted split width and writes the
 * current main split grid columns.
 */
function updateSplitGrid() {
    const split = document.querySelector('.main-split');
    const isSplitMissing = !split;
    const isSplitWidthMissing = runtime.uiSplitTreeW <= 0;

    if (isSplitMissing || isSplitWidthMissing) {
        return;
    }

    const width = split.clientWidth;

    if (!width) {
        return;
    }

    const minimum = Math.max(SPLIT_PANE_MINIMUM_WIDTH_PIXELS, Math.round(width / 3));
    const maximum = width - minimum - RESIZER_TRACK_WIDTH_PIXELS;

    if (maximum < minimum) {
        split.style.gridTemplateColumns = `1fr ${RESIZER_TRACK_WIDTH_PIXELS}px 1fr`;
        return;
    }

    runtime.uiSplitTreeW = limitNumber(runtime.uiSplitTreeW, minimum, maximum);
    split.style.gridTemplateColumns = `${runtime.uiSplitTreeW}px ${RESIZER_TRACK_WIDTH_PIXELS}px 1fr`;
}
