/**
 * Measures whether nested rounded corners are concentric: when a rounded box sits in
 * a rounded container's corner, the container's corner radius must be the box's radius
 * plus the space between their outer edges (R - r = gap), so the band between the two
 * curves is as wide as the straight gap beside it. frontend/styles.css builds every
 * container radius that way from --control-radius (see its :root comment).
 *
 * The layout is read in the browser (collectRoundedPairs); the arithmetic runs here, in
 * small functions over plain numbers.
 * @module cornerGeometry
 */

/**
 * Boxes left out of the check: map tiles and markers (Leaflet's own drawing) and
 * decorative icons hidden from assistive technology (drawings, not containers).
 */
const SKIPPED_SELECTOR = ".leaflet-pane, [aria-hidden='true']";

/**
 * Boxes drawn in the top layer (an open pop-over or modal dialog): they float over the
 * page, placed against the window, so they are not inside the box that holds them in
 * the page and are not paired with it. Their own contents still are.
 */
const TOP_LAYER_SELECTOR = ":popover-open, dialog:modal";

/** A child counts as sitting in a corner when it is at most this far in (px) on both axes. */
const CORNER_REACH = 40;

/** Layout rounds to fractions of a pixel; differences up to this (px) are equal. */
const TOLERANCE = 1;

/** Each corner, and the edges whose gaps it combines. */
const CORNERS = Object.freeze([
  { name: "TopLeft", horizontal: "left", vertical: "top" },
  { name: "TopRight", horizontal: "right", vertical: "top" },
  { name: "BottomLeft", horizontal: "left", vertical: "bottom" },
  { name: "BottomRight", horizontal: "right", vertical: "bottom" },
]);

/** Edges measured from the box's start (the others are measured from its end). */
const START_EDGES = new Set(["left", "top"]);

/**
 * @typedef {{left: number, top: number, right: number, bottom: number}} Box
 * @typedef {Record<string, number[]>} CornerRadii - per corner name, [horizontal,
 *   vertical] radius in px (one value when both are the same)
 * @typedef {object} RoundedPair
 * @property {string} outerName - the container, as tag#id.class
 * @property {string} innerName - the rounded box inside it, as tag#id.class
 * @property {Box} outer - the container's border box
 * @property {Box} inner - the inner box's border box
 * @property {CornerRadii} outerRadii - the container's corner radii
 * @property {CornerRadii} innerRadii - the inner box's corner radii
 */

/**
 * @typedef {object} MeasuredBox - one element as the browser measured it
 * @property {[string, string, string[]]} nameParts - its tag, id ("" for none) and
 *   classes (see nameFromParts)
 * @property {Box} box - its border box
 * @property {CornerRadii} radii - its corner radii
 */

/**
 * In the browser: pair every shown rounded box with its nearest shown rounded
 * ancestor. Boxes that scroll past the ancestor's corner (a scrolling list) are left
 * out: they only pass through the corner. Runs through page.evaluate, so it uses
 * nothing from outside its own body.
 * @param {{skippedSelector: string, topLayerSelector: string}} options - boxes to
 *   leave out, and boxes drawn in the top layer (paired only with their contents)
 * @returns {{outer: MeasuredBox, inner: MeasuredBox}[]} - every pair, as plain data
 */
function collectRoundedPairs({ skippedSelector, topLayerSelector }) {
  const cornerNames = ["TopLeft", "TopRight", "BottomLeft", "BottomRight"];
  const measure = (element) => {
    const style = getComputedStyle(element);
    const { left, top, right, bottom } = element.getBoundingClientRect();
    const radii = cornerNames.map((corner) => [
      corner,
      style[`border${corner}Radius`]
        .split(" ")
        .map((radius) => Number.parseFloat(radius)),
    ]);
    return {
      nameParts: [element.localName, element.id, [...element.classList]],
      box: { left, top, right, bottom },
      radii: Object.fromEntries(radii),
    };
  };
  const isShownAndRounded = (element) => {
    const { box, radii } = measure(element);
    const hasArea = box.right > box.left && box.bottom > box.top;
    const cornerRadii = Object.values(radii);
    return hasArea && cornerRadii.some(([horizontal]) => horizontal > 0);
  };
  const isScrolled = (node) =>
    ["auto", "scroll"].includes(getComputedStyle(node).overflowY) &&
    node.scrollHeight > node.clientHeight + 1;
  // Walks up from the child and stops at the ancestor or at a scrolled box before it.
  const scrollsBetween = (child, ancestor) => {
    let node = child;
    do node = node.parentElement;
    while (node !== ancestor && !isScrolled(node));
    return isScrolled(node);
  };
  const pairs = [];
  for (const child of document.querySelectorAll("body *")) {
    if (child.closest(skippedSelector) || !isShownAndRounded(child)) continue;
    if (child.matches(topLayerSelector)) continue;
    let ancestor = child.parentElement;
    while (ancestor && !isShownAndRounded(ancestor))
      ancestor = ancestor.parentElement;
    if (!ancestor || scrollsBetween(child, ancestor)) continue;
    pairs.push({ outer: measure(ancestor), inner: measure(child) });
  }
  return pairs;
}

/**
 * How far in from the container's edge the inner box's matching edge is.
 * @param {Box} outer - the container's border box
 * @param {Box} inner - the inner box's border box
 * @param {string} edge - "left", "top", "right" or "bottom"
 * @returns {number} - the gap in px (negative when the inner box sticks out)
 */
export const edgeGap = (outer, inner, edge) =>
  START_EDGES.has(edge) ? inner[edge] - outer[edge] : outer[edge] - inner[edge];

/**
 * Read one corner's radii.
 * @param {CornerRadii} radii - a box's corner radii
 * @param {string} cornerName - e.g. "TopLeft"
 * @returns {{x: number, y: number}} - the horizontal and vertical radius in px
 */
const cornerRadius = (radii, cornerName) => {
  const [horizontal, vertical = horizontal] = radii[cornerName];
  return { x: horizontal, y: vertical };
};

/**
 * Write an element's name as tag#id.class.class.
 * @param {[string, string, string[]]} parts - its tag, id ("" for none) and classes
 * @returns {string} - e.g. "section#filters.filters"
 */
export const nameFromParts = ([tag, id, classes]) =>
  tag +
  (id ? `#${id}` : "") +
  classes.map((className) => `.${className}`).join("");

/**
 * Whether a box is a pill or a circle (its radius reaches half its height or width):
 * its corners are as round as they can be, so no container can be concentric with it.
 * @param {Box} box - the box
 * @param {{x: number}} radius - one of its corner radii
 * @returns {boolean} - true for a pill or circle
 */
const isPill = (box, radius) =>
  radius.x >=
  Math.min(box.right - box.left, box.bottom - box.top) / 2 - TOLERANCE;

/**
 * Check one corner of a pair.
 * @param {RoundedPair} pair - the container and the rounded box inside it
 * @param {{name: string, horizontal: string, vertical: string}} corner - one of CORNERS
 * @returns {string|null} - why the corner is uneven, or null when it is concentric or
 *   the inner box is not in that corner
 */
export function cornerProblem(pair, corner) {
  const gapX = edgeGap(pair.outer, pair.inner, corner.horizontal);
  const gapY = edgeGap(pair.outer, pair.inner, corner.vertical);
  const inCorner = [gapX, gapY].every(
    (gap) => gap > -TOLERANCE && gap <= CORNER_REACH,
  );
  const inner = cornerRadius(pair.innerRadii, corner.name);
  // A square corner (two buttons meeting inside a bar) or a pill sets no curve to follow.
  if (!inCorner || inner.x < TOLERANCE || isPill(pair.inner, inner))
    return null;
  const outer = cornerRadius(pair.outerRadii, corner.name);
  const wantedX = inner.x + gapX;
  const wantedY = inner.y + gapY;
  if (
    Math.abs(outer.x - wantedX) <= TOLERANCE &&
    Math.abs(outer.y - wantedY) <= TOLERANCE
  )
    return null;
  return (
    `${pair.outerName} ${corner.name}: radius ${outer.x.toFixed(1)}px, but ` +
    `${pair.innerName} (radius ${inner.x.toFixed(1)}px) is ` +
    `${gapX.toFixed(1)}×${gapY.toFixed(1)}px in, so it should be ` +
    `${wantedX.toFixed(1)}×${wantedY.toFixed(1)}px`
  );
}

/**
 * Check every corner of every pair.
 * @param {RoundedPair[]} pairs - from collectRoundedPairs
 * @returns {string[]} - one line per uneven corner, without repeats (empty when all
 *   nested corners are concentric)
 */
export const unevenCorners = (pairs) => [
  ...new Set(
    pairs.flatMap((pair) =>
      CORNERS.map((corner) => cornerProblem(pair, corner)).filter(Boolean),
    ),
  ),
];

/**
 * Measure the page as it is now drawn.
 * @param {import('@playwright/test').Page} page - the app page
 * @returns {Promise<string[]>} - one line per uneven corner (empty when all are
 *   concentric)
 */
export async function unevenCornersOn(page) {
  const measuredPairs = await page.evaluate(collectRoundedPairs, {
    skippedSelector: SKIPPED_SELECTOR,
    topLayerSelector: TOP_LAYER_SELECTOR,
  });
  return unevenCorners(
    measuredPairs.map(({ outer, inner }) => ({
      outerName: nameFromParts(outer.nameParts),
      innerName: nameFromParts(inner.nameParts),
      outer: outer.box,
      inner: inner.box,
      outerRadii: outer.radii,
      innerRadii: inner.radii,
    })),
  );
}
