'use strict';

/*
 * Renderer layout: resizable panels, splits, drawer, edge handles, and wiring.
 */

const SIDEBAR_BOUNDS = { min: 270, max: 460 };

const REPO_BOUNDS = { min: 250, max: 460 };

const COLLAPSE_OVERSHOOT = 40;   // drag this far past min to collapse the panel

// Content-safe floor for each Tree/Plan pane (keeps plan row from breaking).
const SPLIT_PX_FLOOR = 340;      // never below this, even if 1/3 is smaller

const DRAWER_MIN = 120;

const STATUSBAR_H = 34;

// Smallest Tree+Plan area that still fits both panes at the floor.
const MAIN_MIN = 2 * SPLIT_PX_FLOOR + 5;   // 5 = pane divider

/**
 * Makes a resizer element draggable, invoking onMove during the drag.
 *
 * @param {HTMLElement} resizer - The drag handle.
 * @param {Function} onMove - Called with each mousemove event.
 * @returns {void}
 */
function enableDraggable(resizer, onMove) {
    resizer.addEventListener('mousedown', (event) => {
        event.preventDefault();
        resizer.classList.add('dragging');
        document.body.style.userSelect = 'none';

        const move = (moveEvent) => onMove(moveEvent);
        const stop = () => {
            resizer.classList.remove('dragging');
            document.body.style.userSelect = '';
            document.removeEventListener('mousemove', move);
            document.removeEventListener('mouseup', stop);
            requestSave();
        };
        document.addEventListener('mousemove', move);
        document.addEventListener('mouseup', stop);
    });
}

/**
 * Wires an edge handle: a click reopens to the previous size; a drag resizes live.
 *
 * @param {HTMLElement} handle - The edge handle element.
 * @param {Function} onMove - Called with each move event while dragging.
 * @param {Function} onReopen - Called on a pure click (no drag).
 * @returns {void}
 */
function enableEdgeHandle(handle, onMove, onReopen) {
    handle.addEventListener('mousedown', (event) => {
        event.preventDefault();
        document.body.style.userSelect = 'none';
        const start = { x: event.clientX, y: event.clientY };
        let moved = false;

        const move = (moveEvent) => {
            if (!moved && (Math.abs(moveEvent.clientX - start.x) > 3 || Math.abs(moveEvent.clientY - start.y) > 3)) {
                moved = true;
            }

            if (moved) {
                onMove(moveEvent);
            }
        };
        const stop = () => {
            document.body.style.userSelect = '';
            document.removeEventListener('mousemove', move);
            document.removeEventListener('mouseup', stop);

            if (!moved) {
                onReopen();   // pure click → reopen to the previous size
            }

            requestSave();
        };
        document.addEventListener('mousemove', move);
        document.addEventListener('mouseup', stop);
    });
}

/**
 * Returns the body container's current width.
 *
 * @returns {number} The width in pixels.
 */
function getBodyWidth() {
    return document.querySelector('.body').clientWidth;
}

/**
 * Returns the widest the repo panel may be while keeping Tree+Plan >= MAIN_MIN.
 *
 * @returns {number} The max repo width.
 */
function getRepoMax() {
    const sidebarFixed = state.showSidebar ? runtime.uiSidebarW + 5 : 0;
    return Math.min(REPO_BOUNDS.max, getBodyWidth() - MAIN_MIN - sidebarFixed - 5);
}

/**
 * Returns the widest the sidebar may be while keeping Tree+Plan >= MAIN_MIN.
 *
 * @returns {number} The max sidebar width.
 */
function getSidebarMax() {
    const repoFixed = state.showRepo ? runtime.uiRepoW + 5 : 0;
    return Math.min(SIDEBAR_BOUNDS.max, getBodyWidth() - MAIN_MIN - repoFixed - 5);
}

/**
 * On window resize, shrinks the side panels if they'd push the area below MAIN_MIN.
 *
 * @returns {void}
 */
function limitPanelsToArea() {
    let changed = false;

    if (state.showSidebar) {
        const maximum = Math.max(SIDEBAR_BOUNDS.min, getSidebarMax());

        if (runtime.uiSidebarW > maximum) {
            runtime.uiSidebarW = maximum;
            changed = true;
        }
    }

    if (state.showRepo) {
        const maximum = Math.max(REPO_BOUNDS.min, getRepoMax());

        if (runtime.uiRepoW > maximum) {
            runtime.uiRepoW = maximum;
            changed = true;
        }
    }

    if (changed) {
        updateBodyGrid();
    }
}

/**
 * Wires all resizers, edge handles, and the window-resize fit-up.
 *
 * @returns {void}
 */
function registerResizers() {
    // Horizontal: sidebar width (collapses if dragged past min). clientX = right edge.
    enableDraggable(elements['resizer-left'], (event) => resizeSidebar(event.clientX));

    // Horizontal: repository width (collapses if dragged past min). Hugs right edge.
    enableDraggable(elements['resizer-right'], (event) => resizeRepo(event.clientX));

    enableEdgeHandle(elements['edge-sidebar'], (event) => resizeSidebar(event.clientX),
        () => { state.showSidebar = true; updateBodyGrid(); showLayoutToggles(); });
    enableEdgeHandle(elements['edge-repo'], (event) => resizeRepo(event.clientX),
        () => { state.showRepo = true; updateBodyGrid(); showLayoutToggles(); });
    enableEdgeHandle(elements['edge-console'], (event) => resizeDrawer(event.clientY),
        () => { state.consoleOpen = true; showConsoleState(); });

    // Vertical: drawer height (collapses the console if dragged past min).
    enableDraggable(elements['drawer-resizer'], (event) => resizeDrawer(event.clientY));

    // Horizontal: Tree | Plan split. Raw width from the split's left edge;
    // updateSplitGrid() clamps it to the 1/3-of-area (and px-floor) minimum.
    const split = document.querySelector('.main-split');
    enableDraggable(elements['pane-resizer'], (event) => {
        runtime.uiSplitTreeW = event.clientX - split.getBoundingClientRect().left;
        updateSplitGrid();
    });

    // On window resize: keep side panels from squeezing the area, then re-clamp split.
    window.addEventListener('resize', () => {
        limitPanelsToArea();
        updateSplitGrid();
        updateAccordionLayout();
    });
}

/**
 * Live console-drawer resize; collapses it when dragged past min by the overshoot.
 *
 * @param {number} pointerY - The pointer's Y coordinate.
 * @returns {void}
 */
function resizeDrawer(pointerY) {
    const drawerBottom = window.innerHeight - STATUSBAR_H;
    const maxHeight = Math.round(window.innerHeight * 0.85);   // allow a tall console
    const height = drawerBottom - pointerY;

    if (height < DRAWER_MIN - COLLAPSE_OVERSHOOT) {
        state.consoleOpen = false;
    } else {
        state.consoleOpen = true;
        runtime.consoleHeightPx = limitNumber(height, DRAWER_MIN, maxHeight);
        elements['console-drawer'].style.height = `${runtime.consoleHeightPx}px`;
    }

    showConsoleState();
}

/**
 * Live repo resize; collapses the panel when dragged past min by the overshoot.
 *
 * @param {number} pointerX - The pointer's X coordinate.
 * @returns {void}
 */
function resizeRepo(pointerX) {
    const width = window.innerWidth - pointerX;

    if (width < REPO_BOUNDS.min - COLLAPSE_OVERSHOOT) {
        state.showRepo = false;
    } else {
        state.showRepo = true;
        runtime.uiRepoW = limitNumber(width, REPO_BOUNDS.min, Math.max(REPO_BOUNDS.min, getRepoMax()));
    }

    updateBodyGrid();
    showLayoutToggles();
}

/**
 * Live sidebar resize; collapses the panel when dragged past min by the overshoot.
 *
 * @param {number} pointerX - The pointer's X coordinate (the panel's right edge).
 * @returns {void}
 */
function resizeSidebar(pointerX) {
    if (pointerX < SIDEBAR_BOUNDS.min - COLLAPSE_OVERSHOOT) {
        state.showSidebar = false;
    } else {
        state.showSidebar = true;
        runtime.uiSidebarW = limitNumber(pointerX, SIDEBAR_BOUNDS.min, Math.max(SIDEBAR_BOUNDS.min, getSidebarMax()));
    }

    updateBodyGrid();
    showLayoutToggles();
}

/**
 * Reflects the sidebar/repo visibility on their status-bar toggle buttons.
 *
 * @returns {void}
 */
function showLayoutToggles() {
    elements['toggle-sidebar'].classList.toggle('active', state.showSidebar);
    elements['toggle-repo'].classList.toggle('active', state.showRepo);
    // The console (bottom) button's active state is driven by showConsoleState.
}

/**
 * Toggles the repo panel's visibility.
 *
 * @returns {void}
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
 * Behavior:
 * - Hidden side panels collapse to 0 tracks (kept as grid items so column
 *   mapping never shifts); re-enforces the split floor and re-fits the accordion.
 *
 * @returns {void}
 */
function updateBodyGrid() {
    // Hidden side panels collapse their width and resizer to 0 tracks (kept as
    // grid items so column mapping never shifts); a .collapsed class hides the
    // panel's border/padding so nothing peeks through.
    const sidebarTrack = state.showSidebar ? `${runtime.uiSidebarW}px 5px` : '0px 0px';
    const repoTrack = state.showRepo ? `5px ${runtime.uiRepoW}px` : '0px 0px';
    document.querySelector('.body').style.gridTemplateColumns = `${sidebarTrack} 1fr ${repoTrack}`;
    elements['sidebar'].classList.toggle('collapsed', !state.showSidebar);
    elements['repo'].classList.toggle('collapsed', !state.showRepo);

    // Edge handles appear only while their panel is collapsed.
    if (elements['edge-sidebar']) {
        elements['edge-sidebar'].classList.toggle('visible', !state.showSidebar);
    }

    if (elements['edge-repo']) {
        elements['edge-repo'].classList.toggle('visible', !state.showRepo);
    }

    // The split-area width just changed → re-enforce the Tree/Plan 1/3 minimum.
    updateSplitGrid();
    // Showing/hiding panels or the drawer changes the repo's height → re-fit sections.
    updateAccordionLayout();
}

/**
 * Applies the Tree|Plan split, keeping each pane >= 1/3 of the area (and floor).
 *
 * Behavior:
 * - Only enforced once the divider has been dragged; the un-dragged default keeps
 *   the CSS even 1fr/1fr split.
 *
 * @returns {void}
 */
function updateSplitGrid() {
    const split = document.querySelector('.main-split');

    if (!split || runtime.uiSplitTreeW <= 0) {
        return;
    }

    const width = split.clientWidth;

    if (!width) {
        return;
    }

    const min = Math.max(SPLIT_PX_FLOOR, Math.round(width / 3));
    const max = width - min - 5;     // 5 = divider track

    if (max < min) {                 // area too small to honor both mins
        split.style.gridTemplateColumns = '1fr 5px 1fr';
        return;
    }

    runtime.uiSplitTreeW = limitNumber(runtime.uiSplitTreeW, min, max);
    split.style.gridTemplateColumns = `${runtime.uiSplitTreeW}px 5px 1fr`;
}
