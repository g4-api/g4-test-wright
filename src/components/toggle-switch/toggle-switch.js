'use strict';

/*
 * Reusable on/off switch. Enhances an existing `.switch` button (with its
 * `.switch-label` + `.switch-track`/`.switch-knob` content) with toggle behavior.
 *
 * Usage:  const toggle = newToggleSwitch(button, { onChange });
 *         toggle.set(true);   // sync visual from app state
 *
 * Pure DOM — no app state. Styles live in toggle-switch.css.
 */
(function () {
    /**
     * Enhances a switch button: owns its on/off visual and click toggle.
     *
     * Behavior:
     * - Click flips the visual immediately, then reports the new value via onChange.
     * - `set(on)` syncs the visual from outside (e.g. on app re-render) without firing onChange.
     *
     * @param {HTMLElement} button - The host `.switch` button.
     * @param {object} [options] - Switch options.
     * @param {(checked: boolean) => void} [options.onChange] - Called with the new value on click.
     * @returns {{set: (on: boolean) => void, get: () => boolean}} The switch API.
     *
     * @remarks
     * Explicit context: owns the button's visual state across clicks; never reads app globals.
     */
    function newToggleSwitch(button, options = {}) {
        const onChange = options.onChange || (() => {});

        // Reflect a boolean onto the button's class + ARIA state (the visual contract).
        const set = (on) => {
            button.classList.toggle('on', !!on);
            button.setAttribute('aria-checked', on ? 'true' : 'false');
        };

        const get = () => button.classList.contains('on');

        // Click flips the visual right away and notifies the owner with the new value.
        button.addEventListener('click', () => {
            const next = !get();

            set(next);
            onChange(next);
        });

        return { set, get };
    }

    // Expose the single public entry point on the window.
    window.newToggleSwitch = newToggleSwitch;
})();
