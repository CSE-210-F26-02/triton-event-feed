/**
 * The quick date buttons above the event list (#13): Today, Tomorrow, This weekend,
 * This week and All upcoming. Pressing one applies its dates at once (onChange), as the
 * calendar's Apply does; the button of the applied quick pick is shown pressed, and
 * "All upcoming" while no date filter is on.
 * @module views/dateQuickPicks
 */
import { createElementTree } from "../dom.js";
import { QUICK_PICKS, quickSelection } from "../events/dateQuickPicks.js";
import { eventDayKey } from "../events/eventDays.js";

/** The preset shown pressed while no date filter is on. */
const NO_FILTER_PRESET = "all";

/**
 * Create the quick date buttons.
 * @param {HTMLElement} root - the button group's element (#date-quick-picks; its
 *   children are replaced)
 * @param {{onChange: (selection: object|null) => void, now?: () => Date}} dependencies
 *   - what receives the picked selection (null for All upcoming), and the clock
 *   (injected for tests)
 * @returns {{render(selection: object|null): void}} - render shows the applied filter
 */
export function createDateQuickPicks(
  root,
  { onChange, now = () => new Date() },
) {
  const buttons = QUICK_PICKS.map(([preset, label]) =>
    createElementTree(
      "button",
      {
        type: "button",
        class: "date-quick-picks__button",
        "aria-pressed": String(preset === NO_FILTER_PRESET),
        dataset: { preset },
        onclick: () => onChange(quickSelection(preset, eventDayKey(now()))),
      },
      label,
    ),
  );
  root.replaceChildren(...buttons);
  return {
    render(selection) {
      const activePreset = selection ? selection.preset : NO_FILTER_PRESET;
      for (const button of buttons)
        button.setAttribute(
          "aria-pressed",
          String(button.dataset.preset === activePreset),
        );
    },
  };
}
