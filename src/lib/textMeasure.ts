/**
 * Text measurement for the print export.
 *
 * A label's collision box is only as good as the width it's built from, and a
 * character-count estimate is off by nearly a factor of two between "Illinois
 * Institute of Technology" and "WWWWWWWW" — which is how labels the placer
 * believed were clear ended up overlapping on the sheet. Where a canvas is
 * available (any browser) we ask the real font. On a server, and in jsdom, whose 2D
 * context is unimplemented, the font's own table of letter widths stands in.
 */

/** The font every export string is drawn in. Shared with exportSvg.ts, which draws them. */
export const EXPORT_FONT_STACK = "Helvetica, Arial, sans-serif";

export type TextStyle = {
  fontSizePx: number;
  fontWeight?: number;
  /** SVG `letter-spacing`, added per character — the title and legend heading use it. */
  letterSpacingPx?: number;
};

export type TextMeasurer = (text: string, style: TextStyle) => number;

// Advance widths of Helvetica (and Arial, which matches it), in thousandths of the
// font size, for characters 32 to 126. With these a server lays text out as exactly
// as a browser does, instead of guessing from the number of letters.
const REGULAR =
  "278 278 355 556 556 889 667 191 333 333 389 584 278 333 278 278 556 556 556 556 556 556 556 556 " +
  "556 556 278 278 584 584 584 556 1015 667 667 722 722 667 611 778 722 278 500 667 556 833 722 778 " +
  "667 778 722 667 611 722 667 944 667 667 611 278 278 278 469 556 333 556 556 500 556 556 278 556 " +
  "556 222 222 500 222 833 556 556 556 556 333 500 278 556 500 722 500 500 500 334 260 334 584 ";
const BOLD =
  "278 333 474 556 556 889 722 238 333 333 389 584 278 333 278 278 556 556 556 556 556 556 556 556 " +
  "556 556 333 333 584 584 584 611 975 722 722 722 722 667 611 778 722 278 556 722 611 833 722 778 " +
  "667 778 722 667 611 722 667 944 667 667 611 333 278 333 584 556 333 556 611 556 611 556 333 611 " +
  "611 278 278 556 278 889 611 611 611 611 389 556 333 611 556 778 556 556 500 389 280 389 584 ";
const widthTable = (list: string) => list.trim().split(" ").map(Number);
const WIDTHS = { regular: widthTable(REGULAR), bold: widthTable(BOLD) };

/** How wide text is in Helvetica, without asking a browser. Never zero, so an empty name still takes room. */
export function estimateTextWidth(text: string, style: TextStyle): number {
  const table = (style.fontWeight ?? 400) >= 600 ? WIDTHS.bold : WIDTHS.regular;
  let units = 0;
  let count = 0;
  // An accented letter is as wide as the plain one; its accent adds nothing.
  for (const char of text.normalize("NFD").replace(/\p{M}/gu, "")) {
    const code = char.codePointAt(0)!;
    // Scripts the table doesn't cover are mostly square.
    units += table[code - 32] ?? (code > 0x2e7f ? 1000 : 650);
    count++;
  }
  return (Math.max(units, 250) / 1000) * style.fontSizePx + count * (style.letterSpacingPx ?? 0);
}

function measurementContext(): CanvasRenderingContext2D | null {
  if (typeof document === "undefined") return null;
  try {
    return document.createElement("canvas").getContext("2d");
  } catch {
    return null;
  }
}

/**
 * A measurer backed by a real canvas where one exists, memoized per
 * (text, size, weight, spacing) — the placer asks for the same name once per
 * candidate position, and there are sixteen of those per station.
 */
export function createTextMeasurer(): TextMeasurer {
  const context = measurementContext();
  if (!context) return estimateTextWidth;

  const cache = new Map<string, number>();
  return (text, style) => {
    const weight = style.fontWeight ?? 400;
    const spacing = style.letterSpacingPx ?? 0;
    const key = `${weight}|${style.fontSizePx}|${spacing}|${text}`;
    const cached = cache.get(key);
    if (cached !== undefined) return cached;

    context.font = `${weight} ${style.fontSizePx}px ${EXPORT_FONT_STACK}`;
    const measured = context.measureText(text).width + text.length * spacing;
    // A stub context reports 0 for everything; collapsing every collision box to
    // nothing would be far worse than the estimate.
    const width = measured > 0 ? measured : estimateTextWidth(text, style);
    cache.set(key, width);
    return width;
  };
}

let shared: TextMeasurer | null = null;

/** The process-wide measurer. Built once — creating a canvas per layout is not free. */
export function defaultTextMeasurer(): TextMeasurer {
  shared ??= createTextMeasurer();
  return shared;
}
