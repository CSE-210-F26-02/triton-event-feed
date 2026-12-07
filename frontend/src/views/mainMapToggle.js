/**
 * Toggle button that shows or disables the main map pane (#panel-map), without
 * affecting the map shown inside an event's detail pane (#panel-detail).
 * @module views/mainMapToggle
 */

/** Button labels for the two states. */
const HIDE_MAP_LABEL = "Hide map";
const SHOW_MAP_LABEL = "Show map";

/**
 * Connect the main map toggle button and update the button and map pane on render.
 * Uses a data attribute on the map pane rather than `hidden`, so routeLayout.js can
 * still hide and restore `#panel-map` when Group or My subscriptions panes open.
 * @param {{toggleButton: HTMLButtonElement|null, mapPanel: HTMLElement|null,
 *   onToggle: () => void}} dependencies - the button, the `#panel-map` section, and
 *   what clicking the button does
 * @returns {{render(enabled: boolean): void}} - updates the button and map pane
 */
export function createMainMapToggle({ toggleButton, mapPanel, onToggle }) {
  if (!toggleButton || !mapPanel) return { render: () => {} };
  toggleButton.addEventListener("click", () => onToggle());
  const render = (enabled) => {
    toggleButton.textContent = enabled ? HIDE_MAP_LABEL : SHOW_MAP_LABEL;
    toggleButton.setAttribute("aria-expanded", String(enabled));
    if (enabled) delete mapPanel.dataset.mapDisabled;
    else mapPanel.dataset.mapDisabled = "true";
  };
  return { render };
}
