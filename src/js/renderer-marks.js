'use strict';

/*
 * Renderer marks + filtering: mark counts, the text/mark test filters, and the data
 * feed for the mark-filter component. The dropdown UI lives in the mark-filter
 * component; this module supplies items via getMarkItems() and toggles selection.
 */

/**
 * Comparator that orders marks: selected first, then A-Z, "unmarked" pinned last.
 *
 * @param {string} left - The first mark.
 * @param {string} right - The second mark.
 * @returns {number} A standard comparator result (-1/0/1).
 */
function compareMarks(left, right) {
    const leftSelected = state.selectedMarks.has(left);
    const rightSelected = state.selectedMarks.has(right);

    if (leftSelected !== rightSelected) {
        if (leftSelected) {
            return -1;
        }

        return 1;
    }

    if (left === UNMARKED) {
        return 1;
    }

    if (right === UNMARKED) {
        return -1;
    }

    return left.localeCompare(right);
}

/**
 * Counts how many tests carry each mark.
 *
 * Behavior:
 * - Tests with no marks are counted under the synthetic "unmarked" key.
 *
 * @returns {Map<string, number>} A map of mark -> test count.
 */
function getMarkCounts() {
    const counts = new Map();

    state.tests.forEach((test) => {
        let marks = [UNMARKED];

        if (test.marks?.length) {
            marks = test.marks;
        }

        marks.forEach((mark) => {
            const currentCount = counts.get(mark) || 0;

            counts.set(mark, currentCount + 1);
        });
    });

    return counts;
}

/**
 * Builds the ordered mark list the mark-filter component renders.
 *
 * @returns {Array<{name: string, count: number, selected: boolean}>} The display-ordered marks.
 */
function getMarkItems() {
    const counts = getMarkCounts();

    return [...counts.keys()]
        .sort(compareMarks)
        .map((name) => ({ name, count: counts.get(name), selected: state.selectedMarks.has(name) }));
}

/**
 * Returns the tests visible under the current text + mark filters.
 *
 * @returns {Array<object>} The filtered tests.
 */
function getVisibleTests() {
    return state.tests.filter((test) => {
        const isTextMatching = testTextMatch(test);
        const isMarkMatching = testMarkMatch(test);

        return isTextMatching && isMarkMatching;
    });
}

/**
 * Tests whether a test matches the current mark selection.
 *
 * Behavior:
 * - No selected marks matches everything.
 * - Tests with no marks match only when "unmarked" is selected.
 *
 * @param {object} test - The test to check.
 * @returns {boolean} True when the test matches the mark filter.
 */
function testMarkMatch(test) {
    if (state.selectedMarks.size === 0) {
        return true;
    }

    let marks = [UNMARKED];

    if (test.marks?.length) {
        marks = test.marks;
    }

    return marks.some((mark) => state.selectedMarks.has(mark));
}

/**
 * Tests whether a test matches the current text filter.
 *
 * Behavior:
 * - An empty filter matches everything.
 * - Otherwise matches the lowercased name/file/marks against the query.
 *
 * @param {object} test - The test to check.
 * @returns {boolean} True when the test matches the text filter.
 */
function testTextMatch(test) {
    const query = state.filterText.trim().toLowerCase();

    if (!query) {
        return true;
    }

    const haystack = [test.name, test.file, ...(test.marks || [])].join(' ').toLowerCase();
    return haystack.includes(query);
}

/**
 * Toggles a mark in the active selection and re-renders.
 *
 * @param {string} mark - The mark to toggle.
 * @returns {void}
 */
function toggleMark(mark) {
    if (state.selectedMarks.has(mark)) {
        state.selectedMarks.delete(mark);
    } else {
        state.selectedMarks.add(mark);
    }

    // updates list, counts, trigger chips, and syncs option states
    showApp();
}
