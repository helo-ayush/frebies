/** How wide the sidebar can be dragged, in pixels. */
export const SIDE_MIN = 208;
export const SIDE_MAX = 340;
/** Its width when folded to icons. */
export const SIDE_RAIL = 64;
/** Dragged further left than this, the sidebar folds to icons; dragged back past the second, it opens. The gap keeps it from flickering. */
export const SIDE_FOLD = 130;
export const SIDE_UNFOLD = 160;

/** The same for a tool's controls, on the right. Their usual width and folded strip are in app/app-theme.css (--fb-rail). */
export const RAIL_MIN = 300;
export const RAIL_MAX = 640;
export const RAIL_FOLD = 190;
export const RAIL_UNFOLD = 230;
/** The work beside the controls never gets narrower than this. */
export const STAGE_MIN = 340;
