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
 * `dropdown-panel` and attached to <body>. Pure DOM — no app state. Shared panel
 * positioning lives in dropdown.css.
 */
(function () {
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

        let open = false;

        panel.classList.add('dropdown-panel');
        panel.hidden = true;
        document.body.appendChild(panel);

        // Anchor the panel under the trigger, flipping above when it would overflow the viewport.
        const reposition = () => {
            const rect = trigger.getBoundingClientRect();

            panel.style.width = `${rect.width}px`;
            panel.style.left = `${rect.left}px`;

            const spaceBelow = window.innerHeight - rect.bottom;
            const panelHeight = panel.offsetHeight;

            if (spaceBelow < panelHeight + gap && rect.top > spaceBelow) {
                panel.style.top = `${Math.max(8, rect.top - panelHeight - gap)}px`;
            } else {
                panel.style.top = `${rect.bottom + gap}px`;
            }
        };

        // Dismiss when a pointer press lands outside both the panel and the trigger.
        const onOutside = (event) => {
            if (!panel.contains(event.target) && !trigger.contains(event.target)) {
                closePanel();
            }
        };

        const onEscape = (event) => {
            if (event.key === 'Escape') {
                closePanel();
            }
        };

        function openPanel() {
            if (open) {
                return;
            }

            open = true;
            panel.hidden = false;
            trigger.classList.add('open');
            reposition();

            document.addEventListener('mousedown', onOutside);
            document.addEventListener('keydown', onEscape);
            window.addEventListener('resize', reposition);
            repositionTargets.forEach((target) => target.addEventListener('scroll', reposition));

            onOpen();
        }

        function closePanel() {
            if (!open) {
                return;
            }

            open = false;
            panel.hidden = true;
            trigger.classList.remove('open');

            document.removeEventListener('mousedown', onOutside);
            document.removeEventListener('keydown', onEscape);
            window.removeEventListener('resize', reposition);
            repositionTargets.forEach((target) => target.removeEventListener('scroll', reposition));

            onClose();
        }

        // Toggle from the trigger (a disabled trigger never fires click, so it stays closed).
        trigger.addEventListener('click', () => {
            if (open) {
                closePanel();
            } else {
                openPanel();
            }
        });

        return {
            open: openPanel,
            close: closePanel,
            toggle: () => (open ? closePanel() : openPanel()),
            isOpen: () => open,
            reposition
        };
    }

    // Expose the single public entry point on the window.
    window.newDropdown = newDropdown;
})();
