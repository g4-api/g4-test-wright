'use strict';

/*
 * Reusable themed date-time picker.
 *
 * Usage:  newDateTimePicker(inputElement, { onChange });
 *
 * - The input is a typeable text field in 24h local format: "YYYY-MM-DD HH:MM".
 * - A calendar trigger opens a themed popover with compact numeric fields
 *   (year/month/day + hour/minute) and Now / Clear / OK actions.
 * - Past values are rejected (OK disabled; min = now).
 * - On OK or typing, input.value is updated and an `input` event is dispatched
 *   so existing listeners react immediately (no need to blur).
 *
 * Pure DOM - no Node/Electron APIs. Styles live in date-picker.css.
 *
 * Each helper receives the picker's shared state through an explicit `context`
 * object (built once in newDateTimePicker) rather than reaching into closure
 * state, so the orchestration stays in the main component function.
 */
(function () {
    // Delay before held stepper buttons start repeating, matching common input spinner behavior.
    const AUTO_REPEAT_INITIAL_DELAY_MILLISECONDS = 400;

    // Smallest repeat delay allowed so held steppers accelerate without becoming uncontrollable.
    const AUTO_REPEAT_MINIMUM_DELAY_MILLISECONDS = 45;

    // Multiplier applied after each held-stepper tick to gradually accelerate field changes.
    const AUTO_REPEAT_ACCELERATION_RATIO = 0.8;

    // Past-enabled filters can look back far enough for historical test runs without huge year menus.
    const PAST_ALLOWED_YEAR_LOOKBACK_COUNT = 30;

    // Future scheduling stays within a practical planning horizon.
    const FUTURE_YEAR_LOOKAHEAD_COUNT = 50;

    // Viewport margin that keeps the popover from touching browser edges.
    const POPOVER_VIEWPORT_MARGIN_PIXELS = 8;

    // Minimum popover width that keeps all compact numeric fields inside the border.
    const POPOVER_MINIMUM_WIDTH_PIXELS = 250;

    // Gap between the input wrapper and popover when placing it above or below.
    const POPOVER_ANCHOR_GAP_PIXELS = 6;

    // Future-only pickers re-check validity as "now" moves forward.
    const LIVE_VALIDATION_INTERVAL_MILLISECONDS = 1000;

    // Calendar glyph shown on the field's trigger button.
    const SVG_CALENDAR =
        '<svg viewBox="0 0 640 640" width="16" height="16" fill="currentColor" aria-hidden="true">' +
        '<path d="M224 64C241.7 64 256 78.3 256 96L256 128L384 128L384 96C384 78.3 398.3 64 416 64C433.7 64 ' +
        '448 78.3 448 96L448 128L480 128C515.3 128 544 156.7 544 192L544 224L96 224L96 192C96 156.7 124.7 ' +
        '128 160 128L192 128L192 96C192 78.3 206.3 64 224 64zM96 272L544 272L544 512C544 547.3 515.3 576 ' +
        '480 576L160 576C124.7 576 96 547.3 96 512L96 272z"/></svg>';

    // Up/down carets drawn inside each field's stepper buttons.
    const SVG_CARET_UP =
        '<svg viewBox="0 0 640 640" width="11" height="11" fill="currentColor" aria-hidden="true">' +
        '<path d="M300.3 199.2C312.9 188.9 331.4 189.7 343.1 201.4L471.1 329.4C480.3 338.6 483 352.3 478 ' +
        '364.3C473 376.3 461.4 384 448.5 384L192.5 384C179.6 384 167.9 376.2 162.9 364.2C157.9 352.2 160.7 ' +
        '338.5 169.9 329.4L297.9 201.4L300.3 199.2z"/></svg>';

    const SVG_CARET_DOWN =
        '<svg viewBox="0 0 640 640" width="11" height="11" fill="currentColor" aria-hidden="true">' +
        '<path d="M300.3 440.8C312.9 451 331.4 450.3 343.1 438.6L471.1 310.6C480.3 301.4 483 287.7 478 ' +
        '275.7C473 263.7 461.4 256 448.5 256L192.5 256C179.6 256 167.9 263.8 162.9 275.8C157.9 287.8 160.7 ' +
        '301.5 169.9 310.6L297.9 438.6L300.3 440.8z"/></svg>';

    // ---- Public API ----

    /**
     * Creates a themed date-time picker around an existing text input.
     *
     * Behavior:
     * - Converts the input to a typeable 24h field and wraps it with a trigger.
     * - Builds the popover, assembles the shared context, and wires all events.
     * - Returns a small API to open/close the popover and get/set the value.
     *
     * @param {HTMLInputElement} input - The input element to enhance.
     * @param {object} [options] - Picker options.
     * @param {Function} [options.onChange] - Called with the value on every commit.
     * @returns {{open: Function, close: Function, getValue: Function, setValue: Function}} The picker API.
     *
     * @remarks
     * Uses explicit context because it creates and wires shared component state (DOM elements,
     * timers, listeners) that every helper mutates through the same object instead of closure state.
     */
    function newDateTimePicker(input, options = {}) {
        // Resolve the change callback (default to a no-op).
        let onChange = options.onChange;

        if (!onChange) {
            onChange = () => {};
        }

        // Past-allowing mode (e.g. a date filter) vs future-only (e.g. scheduling).
        const allowPast = !!options.allowPast;

        // Make the input a typeable 24h text field.
        input.setAttribute('type', 'text');
        input.setAttribute('placeholder', 'YYYY-MM-DD HH:MM');
        input.setAttribute('autocomplete', 'off');

        // Wrap the input so the trigger can sit at its right edge.
        const wrapper = document.createElement('div');
        wrapper.className = 'dtp';

        input.parentNode.insertBefore(wrapper, input);
        wrapper.appendChild(input);

        // Add the calendar trigger button next to the input.
        const trigger = document.createElement('button');
        trigger.type = 'button';
        trigger.className = 'dtp-trigger';
        trigger.title = 'Pick date and time';
        trigger.innerHTML = SVG_CALENDAR;

        wrapper.appendChild(trigger);

        // Build the popover (attached to body so it can overlay anything).
        const popover = document.createElement('div');
        popover.className = 'dtp-popover';
        popover.hidden = true;
        popover.innerHTML = writePopover(new Date().getFullYear(), allowPast);

        document.body.appendChild(popover);

        // Assemble the single explicit state object shared by every helper.
        const context = {
            input,
            wrapper,
            trigger,
            popover,
            fields: {
                year: popover.querySelector('.dtp-y'),
                month: popover.querySelector('.dtp-mo'),
                day: popover.querySelector('.dtp-d'),
                hour: popover.querySelector('.dtp-h'),
                minute: popover.querySelector('.dtp-mi')
            },
            okButton: popover.querySelector('.dtp-ok'),
            messageElement: popover.querySelector('.dtp-msg'),
            onChange,
            allowPast,
            isOpen: false,
            liveTimerId: null,
            listeners: null
        };

        // Toggle the popover from the trigger button.
        const onTriggerClick = () => switchPopover(context);

        trigger.addEventListener('click', onTriggerClick);

        // Each field re-clamps + re-validates on input and wires its steppers.
        Object.values(context.fields).forEach((field) => {
            const onFieldInput = () => {
                setDayLimit(context.fields);
                testTimeValidity(context);
            };

            const box = field.closest('.dtp-box');
            const onIncreaseClick = () => stepField(context, field, 1);
            const onDecreaseClick = () => stepField(context, field, -1);

            field.addEventListener('input', onFieldInput);
            enableAutoRepeat(box.querySelector('.dtp-up'), onIncreaseClick);
            enableAutoRepeat(box.querySelector('.dtp-down'), onDecreaseClick);
        });

        // Action buttons: Now seeds the next minute, Clear empties, OK commits.
        const onNowClick = () => setFields(context, getNextMinute());

        const onClearClick = () => {
            setInputValue(context, '');
            closePopover(context);
        };

        const onOkClick = () => saveSelection(context);

        popover.querySelector('.dtp-now').addEventListener('click', onNowClick);
        popover.querySelector('.dtp-clear').addEventListener('click', onClearClick);
        context.okButton.addEventListener('click', onOkClick);

        // Public API for callers that want to drive the picker programmatically.
        return {
            open: () => openPopover(context),
            close: () => closePopover(context),
            getValue: () => input.value,
            setValue: (value) => setInputValue(context, value)
        };
    }

    // ---- Private helpers (sorted A-Z) ----

    /**
     * Closes the popover and tears down its timers and listeners.
     *
     * Behavior:
     * - Hides the popover and clears the live-validation interval.
     * - Removes the listeners registered by openPopover.
     *
     * @param {object} context - The picker context.
     *
     * @remarks
     * Uses explicit context because it mutates picker state and tears down DOM listeners and timers.
     */
    function closePopover(context) {
        // Hide the popover and mark the picker closed.
        context.isOpen = false;
        context.popover.hidden = true;

        // Stop the live re-validation timer.
        clearInterval(context.liveTimerId);
        context.liveTimerId = null;

        // Remove the listeners registered while open, if any.
        if (context.listeners) {
            document.removeEventListener('mousedown', context.listeners.onOutside);
            document.removeEventListener('keydown', context.listeners.onKey);
            window.removeEventListener('resize', context.listeners.onReposition);
            window.removeEventListener('scroll', context.listeners.onReposition, true);
            context.listeners = null;
        }

        // Dim the trigger now that the popover is closed.
        context.trigger.classList.remove('active');
    }

    /**
     * Parses "YYYY-MM-DD HH:MM" (also tolerating the ISO "T" separator) into a Date.
     *
     * Behavior:
     * - Returns null when the text does not match the expected shape.
     * - Rejects impossible dates that would silently roll over (e.g. 2026-02-31).
     *
     * @param {string} value - The text to parse.
     * @returns {Date|null} The parsed local date, or null when invalid.
     *
     * @remarks
     * Uses compute-only behavior because it derives a Date from input text without touching state.
     */
    function convertToDate(value) {
        // Match the strict "YYYY-MM-DD HH:MM" shape (space or "T" between parts).
        let normalizedValue = '';

        if (value) {
            normalizedValue = value.trim();
        }
        const pattern = /^(\d{4})-(\d{2})-(\d{2})[ T](\d{2}):(\d{2})$/;
        const matches = pattern.exec(normalizedValue);

        if (!matches) {
            return null;
        }

        // Convert the captured groups to numbers and build a local Date.
        const [, year, month, day, hour, minute] = matches.map(Number);
        const date = new Date(year, month - 1, day, hour, minute, 0, 0);

        // Reject values that rolled over (the built date differs from the input).
        const isSameYear = date.getFullYear() === year;
        const isSameMonth = date.getMonth() === month - 1;
        const isSameDay = date.getDate() === day;

        const isSameDate = isSameYear && isSameMonth && isSameDay;

        if (!isSameDate) {
            return null;
        }

        return date;
    }

    /**
     * Wires a stepper button so a click steps once and holding auto-repeats.
     *
     * Behavior:
     * - Fires the action once on press, then repeats after 400ms.
     * - Accelerates each repeat (x0.8) down to a 45ms floor.
     * - Stops on mouseup (anywhere) or when the pointer leaves the button.
     *
     * @param {HTMLButtonElement} button - The stepper button.
     * @param {Function} action - The step action to run on each tick.
     *
     * @remarks
     * Uses element and action parameters rather than the picker context because it only wires
     * DOM listeners for a single button and owns its own private timer state.
     */
    function enableAutoRepeat(button, action) {
        // Timers for the initial delay and the accelerating repeat loop.
        let startTimerId = null;
        let tickTimerId = null;

        // Stop owns both timers and the document mouseup listener created by the active press.
        const stop = () => {
            clearTimeout(startTimerId);
            clearTimeout(tickTimerId);
            startTimerId = null;
            tickTimerId = null;
            document.removeEventListener('mouseup', stop);
        };

        // Press starts the auto-repeat flow: step once immediately, then start the
        // delayed accelerating loop while the pointer remains held.
        const onMouseDown = (event) => {
            event.preventDefault();
            action();

            let repeatDelay = AUTO_REPEAT_INITIAL_DELAY_MILLISECONDS;

            // Each tick repeats the action and shortens the next delay.
            const tick = () => {
                action();
                repeatDelay = Math.max(
                    AUTO_REPEAT_MINIMUM_DELAY_MILLISECONDS,
                    repeatDelay * AUTO_REPEAT_ACCELERATION_RATIO
                );
                tickTimerId = setTimeout(tick, repeatDelay);
            };

            startTimerId = setTimeout(tick, AUTO_REPEAT_INITIAL_DELAY_MILLISECONDS);

            document.addEventListener('mouseup', stop);
        };

        // Leaving the button also ends an in-progress auto-repeat.
        button.addEventListener('mousedown', onMouseDown);
        button.addEventListener('mouseleave', stop);
    }

    /**
     * Formats a Date as "YYYY-MM-DD HH:MM" in local time.
     *
     * Behavior:
     * - Uses the local calendar parts (not UTC).
     * - Zero-pads month, day, hour and minute to two digits.
     *
     * @param {Date} date - The date to format.
     * @returns {string} The formatted local date-time string.
     *
     * @remarks
     * Uses compute-only behavior because it derives a formatted string from the provided date
     * without mutating any component state.
     */
    function getDateText(date) {
        // Pads a number to a two-digit, zero-leading string (e.g. 7 -> "07").
        // Local to getDateText because formatting is its only caller.
        const getTwoDigitText = (value) => String(value).padStart(2, '0');

        // Resolve each zero-padded part before composing the final string.
        const fullYear = date.getFullYear();
        const monthText = getTwoDigitText(date.getMonth() + 1);
        const dayText = getTwoDigitText(date.getDate());
        const hourText = getTwoDigitText(date.getHours());
        const minuteText = getTwoDigitText(date.getMinutes());
        const dateText = `${fullYear}-${monthText}-${dayText}`;
        const timeText = `${hourText}:${minuteText}`;

        // Compose the date half and the time half into the local date-time string.
        return `${dateText} ${timeText}`;
    }

    /**
     * Returns how many days a given month has.
     *
     * Behavior:
     * - Uses day 0 of the next month, which JS resolves to the last day of `month`.
     *
     * @param {number} year - The four-digit year.
     * @param {number} month - The month, 1-12.
     * @returns {number} The number of days in that month.
     *
     * @remarks
     * Uses compute-only behavior because it derives a value from its arguments without touching state.
     */
    function getDaysInMonth(year, month) {
        // Day 0 of the following month rolls back to the last day of this month.
        return new Date(year, month, 0).getDate();
    }

    /**
     * Returns "now" rounded up to the start of the next minute.
     *
     * Behavior:
     * - Zeroes seconds and milliseconds.
     * - Advances by one minute so the result is safely in the future.
     *
     * @returns {Date} The next-minute boundary from now.
     *
     * @remarks
     * Uses compute-only behavior because it derives a new Date and does not read or mutate state.
     */
    function getNextMinute() {
        // Start from the current instant and snap to the next whole minute.
        const date = new Date();

        // Zero out the seconds and milliseconds, then step forward by one minute.
        date.setSeconds(0, 0);
        date.setMinutes(date.getMinutes() + 1);

        // Return the resulting date, which is the earliest valid selection.
        return date;
    }

    /**
     * Opens the popover, seeds it, positions it, and wires its listeners.
     *
     * Behavior:
     * - Seeds from the input's value when it is a future time, else from getNextMinute().
     * - Re-validates every second so the past-time state updates live.
     * - Registers outside-click / Escape / Enter / reposition listeners and keeps
     *   their references on the context so closePopover can remove them.
     *
     * @param {object} context - The picker context.
     *
     * @remarks
     * Uses explicit context because it mutates picker state, positions DOM, and registers listeners
     * stored back on the context for later teardown.
     */
    function openPopover(context) {
        // Reveal the popover and mark the picker open.
        context.isOpen = true;
        context.popover.hidden = false;

        // Seed from the input's value; otherwise today (past-allowing) or the next
        // minute (future-only). Future-only pickers never seed a past value.
        const parsed = convertToDate(context.input.value);
        let seedDate;

        if (context.allowPast) {
            if (parsed) {
                seedDate = parsed;
            } else {
                seedDate = new Date();
            }
        } else {
            const isParsedFuture = !!parsed && parsed.getTime() > Date.now();

            if (isParsedFuture) {
                seedDate = parsed;
            } else {
                seedDate = getNextMinute();
            }
        }

        setFields(context, seedDate);

        // Position under the field and focus the day for quick editing.
        setPopoverPosition(context);
        context.fields.day.focus();

        // Future-only pickers re-validate on a timer so the "past" state appears
        // as time passes; past-allowing pickers have no such moving boundary.
        if (!context.allowPast) {
            context.liveTimerId = setInterval(() => testTimeValidity(context), LIVE_VALIDATION_INTERVAL_MILLISECONDS);
        }

        // Build the listeners (closing over context) and keep refs for removal.
        context.listeners = {
            onOutside: (event) => {
                // Close when the click lands outside both popover and wrapper.
                const isInsidePopover = context.popover.contains(event.target);
                const isInsideWrapper = context.wrapper.contains(event.target);

                if (!isInsidePopover && !isInsideWrapper) {
                    closePopover(context);
                }
            },
            onKey: (event) => {
                // Escape closes; Enter commits when a valid future time is set.
                const isEscapeKey = event.key === 'Escape';
                const isEnterCommit = event.key === 'Enter' && !context.okButton.disabled;

                if (isEscapeKey) {
                    closePopover(context);
                } else if (isEnterCommit) {
                    saveSelection(context);
                }
            },
            onReposition: () => setPopoverPosition(context)
        };

        // Register the listeners and keep their references on the context for later removal.
        document.addEventListener('mousedown', context.listeners.onOutside);
        document.addEventListener('keydown', context.listeners.onKey);
        window.addEventListener('resize', context.listeners.onReposition);
        window.addEventListener('scroll', context.listeners.onReposition, true);

        // Light up the trigger while the popover is open.
        context.trigger.classList.add('active');
    }

    /**
     * Reads the five field inputs into a Date.
     *
     * Behavior:
     * - Returns null when any field is empty/non-numeric or out of range.
     * - Validates the day against the actual length of the chosen month/year.
     *
     * @param {object} fields - The field input elements { year, month, day, hour, minute }.
     * @returns {Date|null} The composed local date, or null when incomplete/invalid.
     *
     * @remarks
     * Uses the field elements directly rather than the full context because it only reads their
     * values and returns a derived Date without mutating state.
     */
    function readFields(fields) {
        // Parse each field as a base-10 integer.
        const year = parseInt(fields.year.value, 10);
        const month = parseInt(fields.month.value, 10);
        const day = parseInt(fields.day.value, 10);
        const hour = parseInt(fields.hour.value, 10);
        const minute = parseInt(fields.minute.value, 10);

        // Any blank/non-numeric field means there is no complete date yet.
        if ([year, month, day, hour, minute].some((part) => Number.isNaN(part))) {
            return null;
        }

        // Reject out-of-range month/hour/minute values.
        const isMonthInRange = month >= 1 && month <= 12;
        const isHourInRange = hour >= 0 && hour <= 23;
        const isMinuteInRange = minute >= 0 && minute <= 59;

        if (!isMonthInRange || !isHourInRange || !isMinuteInRange) {
            return null;
        }

        // Reject a day that does not exist in the selected month/year.
        const isDayInRange = day >= 1 && day <= getDaysInMonth(year, month);

        if (!isDayInRange) {
            return null;
        }

        // Build and return a Date from the parts (month is 0-based in the constructor).
        return new Date(year, month - 1, day, hour, minute, 0, 0);
    }

    /**
     * Commits the current selection to the input and closes the popover.
     *
     * Behavior:
     * - Re-validates first; bails (leaving the red/disabled/message state) if invalid.
     * - Otherwise writes the formatted value and closes.
     *
     * @param {object} context - The picker context.
     *
     * @remarks
     * Uses explicit context because it validates, writes the input value, and closes the popover,
     * all of which mutate component and DOM state.
     */
    function saveSelection(context) {
        // Refresh validity; do nothing when the selection isn't a future time.
        if (!testTimeValidity(context)) {
            return;
        }

        // Persist the formatted selection and dismiss the popover.
        setInputValue(context, getDateText(readFields(context.fields)));
        closePopover(context);
    }

    /**
     * Clamps the Day field's maximum to the selected month/year.
     *
     * Behavior:
     * - Does nothing when the year/month are not yet valid numbers.
     * - Sets the day input's max and trims the current value if it overflows.
     *
     * @param {object} fields - The field input elements { year, month, day, ... }.
     *
     * @remarks
     * Uses the field elements directly because it only clamps the Day input and needs no other
     * component state.
     */
    function setDayLimit(fields) {
        // Without a valid year/month there is nothing to clamp against.
        const year = parseInt(fields.year.value, 10);
        const month = parseInt(fields.month.value, 10);

        // Ensure month is in range and both parts are valid numbers before proceeding.
        const isYearMissing = Number.isNaN(year);
        const isMonthMissing = Number.isNaN(month);
        const isMonthInRange = month >= 1 && month <= 12;

        if (isYearMissing || isMonthMissing || !isMonthInRange) {
            return;
        }

        // Cap the day input at the month's length and trim any overflow value.
        const maximum = getDaysInMonth(year, month);
        fields.day.max = maximum;

        // If the current day exceeds the new maximum, trim it down (e.g. when switching to February).
        if (parseInt(fields.day.value, 10) > maximum) {
            fields.day.value = maximum;
        }
    }

    /**
     * Writes a date into the five field inputs and refreshes derived state.
     *
     * Behavior:
     * - Fills year/month/day/hour/minute from the date's local parts.
     * - Re-clamps the day to the month and re-runs validation.
     *
     * @param {object} context - The picker context.
     * @param {Date} date - The date whose parts populate the fields.
     *
     * @remarks
     * Uses explicit context because it writes the field inputs and refreshes derived validation state.
     */
    function setFields(context, date) {
        // Populate each field from the corresponding local date part.
        context.fields.year.value = date.getFullYear();
        context.fields.month.value = date.getMonth() + 1;
        context.fields.day.value = date.getDate();
        context.fields.hour.value = date.getHours();
        context.fields.minute.value = date.getMinutes();

        // Keep the day within the new month and refresh the OK/message state.
        setDayLimit(context.fields);
        testTimeValidity(context);
    }

    /**
     * Writes a value into the input, notifies listeners, and calls onChange.
     *
     * Behavior:
     * - Sets input.value and dispatches a bubbling `input` event so existing
     *   listeners react without needing a blur.
     * - Invokes the picker's onChange callback with the new value.
     *
     * @param {object} context - The picker context.
     * @param {string} value - The value to store in the input.
     *
     * @remarks
     * Uses explicit context because it mutates the input, dispatches an event, and invokes the
     * change callback.
     */
    function setInputValue(context, value) {
        // Update the field and let any `input` listeners react immediately.
        context.input.value = value;
        context.input.dispatchEvent(new Event('input', { bubbles: true }));
        context.onChange(value);
    }

    /**
     * Positions the popover beneath the field, flipping above on overflow.
     *
     * Behavior:
     * - Sizes the box to its own content so every field stays inside the border,
     *   never forcing a width narrower than the fields (which would let the
     *   trailing fields spill outside the box). A min width keeps it from looking
     *   cramped on wide panels.
     * - Anchors under the input, but clamps horizontally so the whole box stays
     *   on-screen - shifting left when it would run past the right edge.
     * - Drops below by default; flips above when there isn't room below.
     *
     * @param {object} context - The picker context.
     *
     * @remarks
     * Uses explicit context because it reads and writes DOM layout for the popover and wrapper.
     */
    function setPopoverPosition(context) {
        const wrapperRectangle = context.wrapper.getBoundingClientRect();

        // Let the box grow to fit all fields; keep it at least as wide as the input.
        context.popover.style.width = 'max-content';
        context.popover.style.minWidth = `${Math.max(wrapperRectangle.width, POPOVER_MINIMUM_WIDTH_PIXELS)}px`;

        // Anchor to the input's left, then clamp so the whole box stays in view:
        // shift left if it would overflow the right edge, never past the left.
        const popoverWidth = context.popover.offsetWidth;
        const maximumLeft = window.innerWidth - popoverWidth - POPOVER_VIEWPORT_MARGIN_PIXELS;
        const left = Math.max(POPOVER_VIEWPORT_MARGIN_PIXELS, Math.min(wrapperRectangle.left, maximumLeft));

        context.popover.style.left = `${left}px`;

        // Place below unless it would overflow and there's more room above.
        const spaceBelow = window.innerHeight - wrapperRectangle.bottom;
        const popoverHeight = context.popover.offsetHeight;
        const isBelowOverflowing = spaceBelow < popoverHeight + POPOVER_ANCHOR_GAP_PIXELS;
        const isMoreRoomAbove = wrapperRectangle.top > spaceBelow;
        const isAbovePlacementPreferred = isBelowOverflowing && isMoreRoomAbove;

        if (isAbovePlacementPreferred) {
            const top = Math.max(
                POPOVER_VIEWPORT_MARGIN_PIXELS,
                wrapperRectangle.top - popoverHeight - POPOVER_ANCHOR_GAP_PIXELS
            );

            context.popover.style.top = `${top}px`;
            return;
        }

        context.popover.style.top = `${wrapperRectangle.bottom + POPOVER_ANCHOR_GAP_PIXELS}px`;
    }

    /**
     * Steps a single field by a delta, clamped to its range (no carry).
     *
     * Behavior:
     * - Reads the field's min/max; the Day field's max tracks the chosen month/year.
     * - Starts from the min when the field is currently empty.
     * - Clamps the result, then re-clamps the day and re-validates.
     *
     * @param {object} context - The picker context.
     * @param {HTMLInputElement} field - The field input being stepped.
     * @param {number} delta - The step amount (+1 or -1).
     *
     * @remarks
     * Uses explicit context because it reads sibling fields to clamp the Day value and refreshes
     * shared validation state.
     */
    function stepField(context, field, delta) {
        // Resolve the lower bound (unbounded when the attribute is empty).
        let minimum = -Infinity;

        if (field.min !== '') {
            minimum = Number(field.min);
        }

        // Resolve the upper bound; the day's max depends on the month/year.
        let maximum = Infinity;

        if (field.max !== '') {
            maximum = Number(field.max);
        }

        if (field === context.fields.day) {
            const year = parseInt(context.fields.year.value, 10);
            const month = parseInt(context.fields.month.value, 10);

            // Ensure month is in range and both parts are valid numbers before proceeding.
            const isYearValid = !Number.isNaN(year);
            const isMonthInRange = month >= 1 && month <= 12;

            if (isYearValid && isMonthInRange) {
                maximum = getDaysInMonth(year, month);
            }
        }

        // Seed an empty field at its min (or 0), then step and clamp to range.
        let value = parseInt(field.value, 10);

        // If the current value is not a valid number, start from the minimum (or 0 if unbounded).
        if (Number.isNaN(value)) {
            value = 0;

            if (Number.isFinite(minimum)) {
                value = minimum;
            }
        }

        // Step the value and clamp it to the field's bounds, preventing any carry between fields.
        value = Math.max(minimum, Math.min(maximum, value + delta));
        field.value = value;

        // Keep the day valid for the month and refresh validity.
        setDayLimit(context.fields);
        testTimeValidity(context);
    }

    /**
     * Toggles the popover open or closed.
     *
     * Behavior:
     * - Closes when currently open; opens otherwise.
     *
     * @param {object} context - The picker context.
     *
     * @remarks
     * Uses explicit context because it routes to open/close, both of which mutate component state.
     */
    function switchPopover(context) {
        // Flip to the opposite open/closed state.
        if (context.isOpen) {
            closePopover(context);
        } else {
            openPopover(context);
        }
    }

    /**
     * Validates the current fields and reflects the result on the popover.
     *
     * Behavior:
     * - A complete date strictly after "now" is valid; OK is enabled only then.
     * - Toggles the popover's `invalid` state and shows the "past" note when a
     *   complete date resolves to the past.
     *
     * @param {object} context - The picker context.
     * @returns {boolean} True when the selection is a valid future time.
     *
     * @remarks
     * Uses explicit context because it reflects validation results onto the popover's DOM and OK button.
     */
    function testTimeValidity(context) {
        // Resolve the current selection and compare it against the present.
        const date = readFields(context.fields);

        // Past-allowing pickers accept any complete date (no future requirement).
        if (context.allowPast) {
            const isComplete = !!date;
            context.okButton.disabled = !isComplete;
            context.popover.classList.toggle('invalid', false);
            context.messageElement.hidden = true;
            return isComplete;
        }

        const now = Date.now();
        const isComplete = !!date;
        const isFuture = isComplete && date.getTime() > now;

        // Enable OK and clear the invalid styling only for a future selection.
        context.okButton.disabled = !isFuture;
        context.popover.classList.toggle('invalid', !isFuture);

        // Show the "past" note only for a complete date that lands in the past.
        const isCompletePast = isComplete && date.getTime() <= now;

        context.messageElement.hidden = !isCompletePast;

        // Return the validity result so callers can react (e.g. saveSelection).
        return isFuture;
    }

    /**
     * Builds the full popover markup: the five fields, separators, and actions.
     *
     * Behavior:
     * - Bounds the Year field to the configured past/future year window.
     * - Lays out year-month-day, then hour:minute, then Now/Clear/OK + the message.
     *
     * @param {number} currentYear - The current year used to derive the Year bounds.
     * @param {boolean} allowPast - When true, the Year field can reach the configured lookback.
     * @returns {string} The popover's inner HTML.
     *
     * @remarks
     * Uses compute-only behavior because it returns markup derived from its arguments without
     * touching component state.
     */
    function writePopover(currentYear, allowPast) {
        // Builds the markup for one labeled numeric field (input + up/down stepper + label).
        // Local to writePopover because the popover is its only caller.
        const writeField = (options) => {
            const { className, label, minimum, maximum } = options;

            // Box holds the number input with the stepper overlaid; label sits below.
            return `
            <div class="dtp-field">
                <div class="dtp-box">
                    <input class="${className}" type="number" inputmode="numeric" aria-label="${label}" min="${minimum}" max="${maximum}">
                    <span class="dtp-spin">
                        <button type="button" class="dtp-up" tabindex="-1" aria-label="Increase ${label}">${SVG_CARET_UP}</button>
                        <button type="button" class="dtp-down" tabindex="-1" aria-label="Decrease ${label}">${SVG_CARET_DOWN}</button>
                    </span>
                </div>
                <span class="dtp-label">${label}</span>
            </div>`;
        };

        // Past-allowing pickers (e.g. a date filter) can reach back; future-only
        // pickers (e.g. scheduling) start at the current year.
        let minimumYear = currentYear;

        if (allowPast) {
            minimumYear = currentYear - PAST_ALLOWED_YEAR_LOOKBACK_COUNT;
        }
        const maximumYear = currentYear + FUTURE_YEAR_LOOKAHEAD_COUNT;

        // Assemble the date/time field row followed by the action row + message.
        return `
            <div class="dtp-fields">
                ${writeField({ className: 'dtp-y', label: 'Year', minimum: minimumYear, maximum: maximumYear })}
                <span class="dtp-sep">-</span>
                ${writeField({ className: 'dtp-mo', label: 'Month', minimum: 1, maximum: 12 })}
                <span class="dtp-sep">-</span>
                ${writeField({ className: 'dtp-d', label: 'Day', minimum: 1, maximum: 31 })}
                <span class="dtp-gap"></span>
                ${writeField({ className: 'dtp-h', label: 'Hour', minimum: 0, maximum: 23 })}
                <span class="dtp-sep">:</span>
                ${writeField({ className: 'dtp-mi', label: 'Min', minimum: 0, maximum: 59 })}
            </div>
            <div class="dtp-actions">
                <button type="button" class="dtp-btn dtp-now">Now</button>
                <button type="button" class="dtp-btn dtp-clear">Clear</button>
                <span class="dtp-flex"></span>
                <button type="button" class="dtp-btn dtp-ok">OK</button>
            </div>
            <div class="dtp-msg" hidden>Selected time is in the past</div>`;
    }

    // Expose the single public entry point on the window.
    window.newDateTimePicker = newDateTimePicker;
})();
