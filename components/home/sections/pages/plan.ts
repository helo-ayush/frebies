/** What is on the paper in the PDF bento. No three.js here, so the page can use it before the 3D arrives. */

/** The invoice, in its own pixels: 378 by 492, 139 to a metre. `lines` is the middle of each line. */
export const BILL = { w: 378, h: 492, metre: 139, lines: [58, 104, 178, 230, 282, 357, 442] };

/** The three documents of Merge, and how many pages each brings. */
export const DOCS = [{ name: "letter", pages: 1 }, { name: "report", pages: 3 }, { name: "photos", pages: 2 }];
/** Pages in the folded sheet of Split. */
export const PANELS = 6;

export interface ScanPlan { w: number; h: number; metre: number; size: number; left: number; first: number; step: number; lines: string[] }
export const SCAN_WIDE: ScanPlan = { w: 744, h: 292, metre: 132, size: 27, left: 46, first: 74, step: 54, lines: ["Flour 500 g, water 350 g, salt 10 g, starter 100 g.", "Mix it at night, cover it and leave it by the window.", "Shape it in the morning. Let it rise for two hours.", "Bake at 230 degrees until the crust starts to sing."] };
export const SCAN_TALL: ScanPlan = { w: 330, h: 372, metre: 108, size: 21, left: 26, first: 52, step: 41, lines: ["Flour 500 g, water 350 g,", "salt 10 g, starter 100 g.", "Mix it at night, cover it", "and leave it by the window.", "Shape it in the morning.", "Let it rise for two hours.", "Bake at 230 degrees until", "the crust starts to sing."] };
