'use strict';

/*
 * Reusable dropdown mechanics for a trigger button + floating panel:
 * open/close, anchor positioning (flips above on overflow), outside-click and
 * Escape dismissal, and reposition on resize/scroll.
 *
 * Usage:
 *   const dropdown = newDropdown({ trigger, panel, repositionTargets, onOpen, onClose });
 *   dropdown.toggle();  dropdown.open();  dropdown.close();  dropdown.isOpen();
 *
 * The caller supplies the trigger and a panel element; the panel is tagged with
 * `dropdown-panel` and attached to <body>. Pure DOM - no app state. Shared panel
 * positioning lives in dropdown.css.
 */
(function () {
    // Minimum viewport margin used when a flipped dropdown would otherwise touch the edge.
    const VIEWPORT_MARGIN_PIXELS = 8;

    /**
     * Wires dropdown open/close/positioning around a trigger and a floating panel.
     *
     * @param {object} options - Dropdown options.
     * @param {HTMLElement} options.trigger - The button that toggles the panel.
     * @param {HTMLElement} options.panel - The floating panel element (moved to <body>).
     * @param {number} [options.gap] - Pixel gap between trigger and panel.
     * @param {HTMLElement[]} [options.repositionTargets] - Extra scroll containers that reposition the panel.
     * @param {() => void} [options.onOpen] - Called after the panel opens.
     * @param {() => void} [options.onClose] - Called after the panel closes.
     * @returns {{open: Function, close: Function, toggle: Function, isOpen: () => boolean, reposition: Function}} The dropdown API.
     *
     * @remarks
     * Explicit context: owns the open flag, panel element, and document/window listeners; no app globals.
     */
    function newDropdown(options) {
        const { trigger, panel, gap = 4, repositionTargets = [], onOpen = () => {}, onClose = () => {} } = options;

        let isPanelOpen = false;

        panel.classList.add('dropdown-panel');
        panel.hidden = true;
        document.body.appendChild(panel);

        // Anchor the panel under the trigger, flipping above when it would overflow the viewport.
        const reposition = () => {
            const triggerRectangle = trigger.getBoundingClientRect();

            panel.style.width = `${triggerRectangle.width}px`;
            panel.style.left = `${triggerRectangle.left}px`;

            const spaceBelow = window.innerHeight - triggerRectangle.bottom;
            const panelHeight = panel.offsetHeight;
            const isBelowOverflowing = spaceBelow < panelHeight + gap;
            const isMoreRoomAbove = triggerRectangle.top > spaceBelow;
            const isAbovePlacementPreferred = isBelowOverflowing && isMoreRoomAbove;

            if (isAbovePlacementPreferred) {
                panel.style.top = `${Math.max(VIEWPORT_MARGIN_PIXELS, triggerRectangle.top - panelHeight - gap)}px`;
            } else {
                panel.style.top = `${triggerRectangle.bottom + gap}px`;
            }
        };

        // Document mousedown continues the open flow by dismissing only when the
        // pointer lands outside both owned elements.
        const onOutside = (event) => {
            const isInsidePanel = panel.contains(event.target);
            const isInsideTrigger = trigger.contains(event.target);

            if (!isInsidePanel && !isInsideTrigger) {
                hidePanel();
            }
        };

        // Escape is a temporary document listener owned by the current open panel.
        const onEscape = (event) => {
            if (event.key === 'Escape') {
                hidePanel();
            }
        };

        /**
         * Hides the panel and removes every temporary listener installed by showPanel.
         *
         * @returns {void}
         *
         * @remarks
         * Uses explicit closure context because the dropdown owns its open flag, panel DOM,
         * trigger class, and document/window listeners.
         */
        function hidePanel() {
            if (!isPanelOpen) {
                return;
            }

            isPanelOpen = false;
            panel.hidden = true;
            trigger.classList.remove('open');

            document.removeEventListener('mousedown', onOutside);
            document.removeEventListener('keydown', onEscape);
            window.removeEventListener('resize', reposition);
            repositionTargets.forEach((target) => target.removeEventListener('scroll', reposition));

            onClose();
        }

        /**
         * Shows the panel, positions it, and installs temporary dismissal/reposition listeners.
         *
         * @returns {void}
         *
         * @remarks
         * Uses explicit closure context because opening mutates the shared panel state and owns
         * the cleanup responsibility that closePanel later performs.
         */
        function showPanel() {
            if (isPanelOpen) {
                return;
            }

            isPanelOpen = true;
            panel.hidden = false;
            trigger.classList.add('open');
            reposition();

            // These listeners are active only while the panel is open; hidePanel removes
            // them regardless of whether dismissal comes from click, Escape, or API close().
            document.addEventListener('mousedown', onOutside);
            document.addEventListener('keydown', onEscape);
            window.addEventListener('resize', reposition);
            repositionTargets.forEach((target) => target.addEventListener('scroll', reposition));

            onOpen();
        }

        // Trigger click is the user-owned toggle point; browser-disabled triggers never
        // dispatch it, so disabled dropdowns stay closed without extra guards.
        const onTriggerClick = () => {
            if (isPanelOpen) {
                hidePanel();
            } else {
                showPanel();
            }
        };

        trigger.addEventListener('click', onTriggerClick);

        // Programmatic toggle follows the same open/close paths as the trigger, preserving
        // listener setup and teardown behavior for API callers.
        const updatePanelVisibility = () => {
            if (isPanelOpen) {
                hidePanel();
                return;
            }

            showPanel();
        };

        return {
            open: showPanel,
            close: hidePanel,
            toggle: updatePanelVisibility,
            isOpen: () => isPanelOpen,
            reposition
        };
    }

    // Expose the single public entry point on the window.
    window.newDropdown = newDropdown;
})();
