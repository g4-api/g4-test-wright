'use strict';

/*
 * Renderer testing tree: file-path tree rendering and drag source.
 */

/**
 * Clears all discovered tests from the tree (after confirmation).
 *
 * Behavior:
 * - Leaves the plan untouched; resets marks/collapsed state and idle status.
 *
 * @returns {Promise<void>}
 */
async function clearTree() {
    if (state.tests.length === 0) {
        return;
    }

    const confirmed = await confirmDialog({
        title: 'Clear tree',
        message: 'This clears all discovered tests from the tree. You will need to run ' +
            'Discover again to repopulate it. The plan is unaffected. Continue?',
        confirmLabel: 'Clear tree',
        cancelLabel: 'Cancel'
    });

    if (!confirmed) {
        return;
    }

    state.tests = [];
    state.selectedMarks.clear();
    state.collapsedNodes.clear();

    if (runtime.activeRuns === 0) {
        updateIdleStatus();
    }

    writeLog('Tree cleared. Run Discover to repopulate.', 'muted');
    showApp();
}

/**
 * Makes a tree row a drag source that carries test ids into the plan.
 *
 * @param {HTMLElement} rowElement - The draggable row.
 * @param {string[]} ids - The test ids to carry.
 * @param {string} label - The drag's text/plain label.
 * @returns {void}
 */
function enableTreeDrag(rowElement, ids, label) {
    rowElement.addEventListener('dragstart', (event) => {
        runtime.dragPayload = { kind: 'tests', ids };
        event.dataTransfer.effectAllowed = 'copy';
        event.dataTransfer.setData('text/plain', label);
        rowElement.classList.add('dragging');
    });
    rowElement.addEventListener('dragend', () => {
        rowElement.classList.remove('dragging');
        runtime.dragPayload = null;
        clearPlanDropMarkers();
    });
}

/**
 * Returns all test ids under a node, in display order (child dirs/files, then tests).
 *
 * @param {object} node - The tree node.
 * @returns {string[]} The contained test ids.
 */
function getNodeTestIds(node) {
    let ids = [];
    getSortedChildren(node).forEach((child) => { ids = ids.concat(getNodeTestIds(child)); });
    node.tests.forEach((test) => ids.push(test.id));
    return ids;
}

/**
 * Returns a node's child nodes sorted by name.
 *
 * @param {object} node - The tree node.
 * @returns {Array<object>} The sorted child nodes.
 */
function getSortedChildren(node) {
    return [...node.children.values()].sort((left, right) => left.name.localeCompare(right.name));
}

/**
 * Creates a nested tree from each visible test's file path.
 *
 * Behavior:
 * - Branch nodes are directories/files; leaf entries are the tests on the file node.
 *
 * @param {Array<object>} tests - The visible tests.
 * @returns {object} The synthetic root node.
 */
function newFileTree(tests) {
    const root = { name: '', path: '', children: new Map(), tests: [] };
    tests.forEach((test) => {
        const parts = (test.file || 'unknown').split('/').filter(Boolean);
        let node = root;
        let path = '';
        parts.forEach((part) => {
            path = path ? `${path}/${part}` : part;

            if (!node.children.has(part)) {
                node.children.set(part, { name: part, path, children: new Map(), tests: [] });
            }

            node = node.children.get(part);
        });
        node.tests.push(test);
    });
    return root;
}

/**
 * Renders the testing tree for the visible tests (or an empty state).
 *
 * @returns {void}
 */
function showTree() {
    const list = elements['tree-list'];

    if (!state.folderPath) {
        list.innerHTML = writeEmptyState(FOLDER_ICON, 'No folder selected',
            'Choose a tests folder from the sidebar to begin.');
        return;
    }

    if (state.tests.length === 0) {
        list.innerHTML = writeEmptyState(SEARCH_ICON, 'No tests discovered',
            'Run discovery to populate the tree with pytest tests.');
        return;
    }

    const visible = getVisibleTests();

    if (visible.length === 0) {
        list.innerHTML = writeEmptyState('&#128302;', 'No tests match filter',
            'Adjust the text filter or mark selection to see tests.');
        return;
    }

    list.innerHTML = '';
    const root = newFileTree(visible);
    getSortedChildren(root).forEach((child) => list.appendChild(showTreeNode(child, 0)));
    root.tests.forEach((test) => list.appendChild(showTreeLeaf(test, 0)));
}

/**
 * Renders one test leaf row (name + mark chips).
 *
 * @param {object} test - The test.
 * @param {number} depth - The indentation depth.
 * @returns {HTMLElement} The leaf row element.
 */
function showTreeLeaf(test, depth) {
    const row = document.createElement('div');
    row.className = 'tree-row tree-leaf';
    row.style.paddingLeft = `${8 + depth * 16}px`;
    row.draggable = true;
    row.title = 'Drag into the plan';

    const chips = (test.marks || []).map((mark) => `<span class="chip">${mark}</span>`).join('');
    row.innerHTML =
        '<span class="tree-caret"></span>' +
        `<span class="tree-name">${test.name}</span>` +
        `<span class="tree-chips">${chips}</span>`;

    enableTreeDrag(row, [test.id], test.id);
    return row;
}

/**
 * Renders one branch row (directory/file) plus its children when expanded.
 *
 * @param {object} node - The branch node.
 * @param {number} depth - The indentation depth.
 * @returns {DocumentFragment} The branch fragment.
 */
function showTreeNode(node, depth) {
    const fragment = document.createDocumentFragment();
    const collapsed = state.collapsedNodes.has(node.path);
    const ids = getNodeTestIds(node);

    const row = document.createElement('div');
    row.className = 'tree-row tree-branch';
    row.style.paddingLeft = `${8 + depth * 16}px`;
    row.draggable = true;
    row.title = 'Drag to add all tests here to the plan';
    // Show the top-level "tests" root as "Test Files".
    const label = depth === 0 && node.name === 'tests' ? 'Test Files' : node.name;
    row.innerHTML =
        `<span class="tree-caret${collapsed ? ' collapsed' : ''}">&#9656;</span>` +
        `<span class="tree-name">${label}</span>` +
        `<span class="tree-count">${ids.length}</span>`;

    row.addEventListener('click', () => {
        if (collapsed) {
            state.collapsedNodes.delete(node.path);
        } else {
            state.collapsedNodes.add(node.path);
        }

        showApp();
    });
    enableTreeDrag(row, ids, node.path);
    fragment.appendChild(row);

    if (!collapsed) {
        getSortedChildren(node).forEach((child) => fragment.appendChild(showTreeNode(child, depth + 1)));
        node.tests.forEach((test) => fragment.appendChild(showTreeLeaf(test, depth + 1)));
    }

    return fragment;
}
