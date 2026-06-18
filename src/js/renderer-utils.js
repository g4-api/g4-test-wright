'use strict';

/*
 * Renderer utilities: HTML escaping, timestamps, path/date helpers, shared UI primitives + icons.
 */

// Flat folder glyph for the empty state; fill inherits the themed icon color.
const FOLDER_ICON =
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 640 640" width="28" height="28" ' +
    'fill="currentColor" aria-hidden="true">' +
    '<path d="M128 512L512 512C547.3 512 576 483.3 576 448L576 208C576 172.7 547.3 144 512 ' +
    '144L362.7 144C355.8 144 349 141.8 343.5 137.6L305.1 108.8C294 100.5 280.5 96 266.7 ' +
    '96L128 96C92.7 96 64 124.7 64 160L64 448C64 483.3 92.7 512 128 512z"/></svg>';

// Flat search glyph for the "no tests discovered" empty state.
const SEARCH_ICON =
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 640 640" width="28" height="28" ' +
    'fill="currentColor" aria-hidden="true">' +
    '<path d="M480 272C480 317.9 465.1 360.3 440 394.7L566.6 521.4C579.1 533.9 579.1 554.2 ' +
    '566.6 566.7C554.1 579.2 533.8 579.2 521.3 566.7L394.7 440C360.3 465.1 317.9 480 272 ' +
    '480C157.1 480 64 386.9 64 272C64 157.1 157.1 64 272 64C386.9 64 480 157.1 480 272zM272 ' +
    '416C351.5 416 416 351.5 416 272C416 192.5 351.5 128 272 128C192.5 128 128 192.5 128 ' +
    '272C128 351.5 192.5 416 272 416z"/></svg>';

/**
 * Formats a date as "YYYY-MM-DD HH:MM" in local time.
 *
 * @param {Date} date - The date to format.
 * @returns {string} The formatted local date-time.
 */
function formatDateTime(date) {
    const pad = (value) => String(value).padStart(2, '0');
    return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ` +
        `${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

/**
 * Returns the directory portion of a file path (handles both separators).
 *
 * @param {string} filePath - The file path.
 * @returns {string} The path with its trailing "/name" (or "\name") removed.
 */
function getDirectoryName(filePath) {
    // Strip the final separator and everything after it.
    return filePath.replace(/[\\/][^\\/]*$/, '');
}

/**
 * Escapes text for safe interpolation into innerHTML.
 *
 * Behavior:
 * - Replaces &, <, >, " and ' with their HTML entities.
 *
 * @param {*} value - The value to escape (coerced to string).
 * @returns {string} The escaped text.
 */
function getEscapedHtml(value) {
    return String(value).replace(/[&<>"']/g, (character) =>
        ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[character]));
}

/**
 * Joins a directory and a name using the directory's own separator.
 *
 * @param {string} directory - The directory path.
 * @param {string} name - The trailing segment to append.
 * @returns {string} The combined path.
 */
function joinPath(directory, name) {
    // Infer the separator from the directory (Windows paths use "\").
    const separator = directory.includes('\\') ? '\\' : '/';
    return `${directory.replace(/[\\/]+$/, '')}${separator}${name}`;
}

/**
 * Clamps a number to the inclusive [min, max] range.
 *
 * @param {number} value - The value to clamp.
 * @param {number} min - The lower bound.
 * @param {number} max - The upper bound.
 * @returns {number} The clamped value.
 */
function limitNumber(value, min, max) {
    return Math.max(min, Math.min(max, value));
}

/**
 * Tests whether a date-time string is a valid future time.
 *
 * @param {string} value - The date-time string.
 * @returns {boolean} True when it parses to a time after now.
 */
function testFutureDateTime(value) {
    if (!value) {
        return false;
    }

    const time = new Date(value).getTime();
    return Number.isFinite(time) && time > Date.now();
}

/**
 * Returns markup for an empty-state placeholder.
 *
 * @param {string} icon - The icon HTML.
 * @param {string} title - The heading text.
 * @param {string} subtitle - The supporting text.
 * @returns {string} The empty-state HTML.
 */
function writeEmptyState(icon, title, subtitle) {
    return newEmptyState({ icon, title, subtitle }).outerHTML;
}
