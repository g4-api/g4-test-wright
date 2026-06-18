'use strict';

/*
 * Reusable on/off switch. Enhances an existing `.switch` button (with its
 * `.switch-label` + `.switch-track`/`.switch-knob` content) with toggle behavior.
 *
 * Usage:  const toggle = newToggleSwitch(button, { onChange });
 *         toggle.set(true);   // sync visual from app state
 *
 * Pure DOM - no app state. Styles live in toggle-switch.css.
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
     * @returns {{set: (isOn: boolean) => void, get: () => boolean}} The switch API.
     *
     * @remarks
     * Explicit context: owns the button's visual state across clicks; never reads app globals.
     */
    function newToggleSwitch(button, options = {}) {
        let onChange = options.onChange;

        if (!onChange) {
            onChange = () => {};
        }

        // Reflect a boolean onto the button's class + ARIA state, which is the visual
        // contract shared with the app and CSS.
        const setSwitchState = (isOn) => {
            const ariaChecked = String(!!isOn);

            button.classList.toggle('on', !!isOn);
            button.setAttribute('aria-checked', ariaChecked);
        };

        const getSwitchState = () => button.classList.contains('on');

        // Click is the only component-owned mutation path: it flips the visual first so
        // keyboard/mouse users see immediate feedback, then reports the new value outward.
        const onButtonClick = () => {
            const isNextOn = !getSwitchState();

            setSwitchState(isNextOn);
            onChange(isNextOn);
        };

        button.addEventListener('click', onButtonClick);

        return { set: setSwitchState, get: getSwitchState };
    }

    // Expose the single public entry point on the window.
    window.newToggleSwitch = newToggleSwitch;
})();
