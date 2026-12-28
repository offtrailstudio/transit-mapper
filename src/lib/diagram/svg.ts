import type { Diagram } from "./compose";
import { contrast, showsUp, type Ground } from "./ground";
import { ROW_HEIGHT, LABEL_WEIGHT } from "./labels";
import type { Point } from "./lattice";
import { pathData } from "./paths";
import type { DiagramSheet, PlacedWater } from "./sheet";

const DARK_DOT = "#16181d";
const PALE_DOT = "#fffaf0";

export function escapeXml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;");
}

const f = (n: number) => String(Number(n.toFixed(1)));

/** Dark dots, except on a line too dark to show them well. */
export const dotColor = (line: string) => (contrast(line, DARK_DOT) < 3.5 ? PALE_DOT : DARK_DOT);

/** How far a line's outline shows, as a share of its width. */
const EDGE = 0.11;

/**
 * A route keeps its own colour on every ground. Where that would sink into the ground,
 * the lines get a thin outline in the ink: all of them, so the map stays one drawing.
 */
export const outlined = (colors: string[], ground: Ground) => colors.some((color) => !showsUp(color, ground));

export type DiagramSvgOptions = { fontFamily: string };

export function diagramLines({ lines, lineWidth }: Diagram, ground: Ground): string {
  const stroke = (corners: Diagram["lines"][number]["corners"], color: string, width: number) =>
    `<path d="${pathData(corners)}" fill="none" stroke="${escapeXml(color)}" stroke-width="${f(width)}" stroke-linecap="round" stroke-linejoin="round"/>`;
  const edges = outlined(lines.map(({ color }) => color), ground) ? lines.map(({ corners }) => stroke(corners, ground.ink, lineWidth * (1 + EDGE * 2))) : [];
  return [...edges, ...lines.map(({ corners, color }) => stroke(corners, color, lineWidth))].join("\n");
}

export function diagramDots({ lines, stops, dotRadius }: Diagram, ground: Ground): string {
  const dots = lines.flatMap(({ dots: own, color }) => own.filter((dot) => !stops[dot.node].hub).map((dot) => ({ ...dot, color })));
  const hubs = stops.flatMap(({ hub }) => (hub ? [`<path d="M${f(hub.from[0])} ${f(hub.from[1])}L${f(hub.to[0])} ${f(hub.to[1] + 0.1)}" stroke="${ground.ink}" stroke-width="${f(hub.radius * 2)}" stroke-linecap="round"/>`] : []));
  const small = dots
    .filter(
      // Where lines cross at a stop their dots can all but coincide. The one on the
      // line drawn on top stands for both; two half-hidden dots would read as a smudge.
      ({ node, at }, i) =>
        !dots.some((over, j) => j > i && over.node === node && Math.hypot(over.at[0] - at[0], over.at[1] - at[1]) < dotRadius * 1.4)
    )
    .map(
      ({ node, at, color }) =>
        `<circle cx="${f(at[0])}" cy="${f(at[1])}" r="${f(stops[node].hidden ? dotRadius * 0.6 : dotRadius)}" fill="${dotColor(color)}"/>`
    );
  return [...hubs, ...small].join("\n");
}

export function diagramLabels({ stops, fontSize }: Diagram, ground: Ground, { fontFamily }: DiagramSvgOptions): string {
  const names = stops.flatMap(({ label }) => {
    if (!label) return [];
    // Each row sits on its own baseline, so no viewer has to agree on what "middle" means.
    const rows = label.rows.map(
      (row, i) => `<tspan x="${f(label.x)}" y="${f(label.top + label.size * (0.74 + ROW_HEIGHT * i))}">${escapeXml(row)}</tspan>`
    );
    const size = Math.abs(label.size - fontSize) > 0.05 ? ` font-size="${f(label.size)}"` : "";
    return [`<text text-anchor="${label.align}"${size}>${rows.join("")}</text>`];
  });
  return `<g font-family="${fontFamily}" font-size="${f(fontSize)}" font-weight="${LABEL_WEIGHT}" fill="${ground.ink}">\n${names.join("\n")}\n</g>`;
}

/** An outline with every corner rounded by the same amount. */
function ringData(points: Point[], radius: number): string {
  const count = points.length;
  const toward = (p: Point, q: Point, by: number): Point => {
    const length = Math.hypot(q[0] - p[0], q[1] - p[1]) || 1;
    const share = Math.min(by, length / 2) / length;
    return [p[0] + (q[0] - p[0]) * share, p[1] + (q[1] - p[1]) * share];
  };
  return `${points
    .map((p, i) => {
      const a = toward(p, points[(i + count - 1) % count], radius);
      const b = toward(p, points[(i + 1) % count], radius);
      return `${i === 0 ? "M" : "L"}${f(a[0])} ${f(a[1])}Q${f(p[0])} ${f(p[1])} ${f(b[0])} ${f(b[1])}`;
    })
    .join("")}Z`;
}

export function sheetWater(water: PlacedWater, ground: Ground, { fontFamily }: DiagramSvgOptions): string {
  const open = (points: Point[], radius: number) =>
    pathData(points.map((at, i) => ({ at, radius: i === 0 || i === points.length - 1 ? 0 : radius })));
  const parts: string[] = [];
  if (water.areas.length > 0) {
    parts.push(`<path d="${water.areas.map((ring) => ringData(ring, water.radius)).join("")}" fill="${ground.water}" fill-rule="evenodd"/>`);
  }
  for (const { points, width } of water.rivers) {
    parts.push(`<path d="${open(points, Math.max(water.radius, width * 0.9))}" fill="none" stroke="${ground.water}" stroke-width="${f(width)}" stroke-linecap="round"/>`);
  }
  for (const { points, width } of water.strips) {
    parts.push(`<path d="${open(points, width / 2)}" fill="none" stroke="${ground.land}" stroke-width="${f(width)}" stroke-linecap="square"/>`);
  }
  for (const { text, at, turn, size } of water.names) {
    const [x, y] = at.map(f);
    parts.push(
      `<text transform="translate(${x} ${y}) rotate(${f(turn)})" y="${f(size * 0.35)}" text-anchor="middle" font-family="${fontFamily}" font-size="${f(size)}" letter-spacing="${f(size * 0.06)}" fill="${ground.quiet}">${escapeXml(text)}</text>`
    );
  }
  return parts.join("\n");
}

/** The whole sheet as one self-contained SVG. */
export function sheetSvg(sheet: DiagramSheet, options: DiagramSvgOptions): string {
  const { widthPx, heightPx, ground, diagram, water, texts, key } = sheet;
  const edged = outlined(key.map(({ color }) => color), ground);
  const parts = [
    `<rect width="${widthPx}" height="${heightPx}" fill="${ground.land}"/>`,
    water ? sheetWater(water, ground, options) : "",
    diagramLines(diagram, ground),
    diagramDots(diagram, ground),
    diagramLabels(diagram, ground, options),
    ...key.flatMap(({ color, x, y, length, lineWidth }) => [
      ...(edged ? [`<path d="M${f(x + lineWidth / 2)} ${f(y)}H${f(x + length - lineWidth / 2)}" stroke="${ground.ink}" stroke-width="${f(lineWidth * (1 + EDGE * 2))}" stroke-linecap="round"/>`] : []),
      `<path d="M${f(x + lineWidth / 2)} ${f(y)}H${f(x + length - lineWidth / 2)}" stroke="${escapeXml(color)}" stroke-width="${f(lineWidth)}" stroke-linecap="round"/>`,
      ...[lineWidth / 2, length - lineWidth / 2].map((along) => `<circle cx="${f(x + along)}" cy="${f(y)}" r="${f(lineWidth * 0.31)}" fill="${dotColor(color)}"/>`),
    ]),
    `<g font-family="${options.fontFamily}" fill="${ground.ink}">`,
    ...texts.map(
      ({ text, x, y, size, weight, align, spacing }) =>
        `<text x="${f(x)}" y="${f(y)}" font-size="${f(size)}" font-weight="${weight}"${align === "end" ? ' text-anchor="end"' : ""}${spacing ? ` letter-spacing="${f(spacing)}"` : ""}>${escapeXml(text)}</text>`
    ),
    "</g>",
  ];
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${widthPx}" height="${heightPx}" viewBox="0 0 ${widthPx} ${heightPx}">\n${parts.filter(Boolean).join("\n")}\n</svg>`;
}

/** The map part of a sheet and nothing else, cropped to what's drawn. */
function cropped(sheet: DiagramSheet, options: DiagramSvgOptions, square: boolean, withNames: boolean): string {
  const { diagram, water, ground } = sheet;
  if (diagram.lines.length === 0) return "";
  const pad = Math.max(diagram.lineWidth * 1.6, diagram.fontSize * 0.8);
  const { extent } = diagram;
  let [x, y] = [extent.minX - pad, extent.minY - pad];
  let [width, height] = [extent.maxX - extent.minX + pad * 2, extent.maxY - extent.minY + pad * 2];
  if (square) {
    const side = Math.max(width, height);
    [x, y] = [x - (side - width) / 2, y - (side - height) / 2];
    [width, height] = [side, side];
  }
  const parts = [
    `<rect x="${f(x)}" y="${f(y)}" width="${f(width)}" height="${f(height)}" fill="${ground.land}"/>`,
    water ? sheetWater(withNames ? water : { ...water, names: [] }, ground, options) : "",
    diagramLines(diagram, ground),
    diagramDots(diagram, ground),
    withNames ? diagramLabels(diagram, ground, options) : "",
  ];
  const size = square ? ' width="100%" height="100%"' : "";
  return `<svg xmlns="http://www.w3.org/2000/svg"${size} viewBox="${[x, y, width, height].map(f).join(" ")}" preserveAspectRatio="xMidYMid meet">\n${parts.filter(Boolean).join("\n")}\n</svg>`;
}

/** For a chat card: names, no title or key. */
export const cardSvg = (sheet: DiagramSheet, options: DiagramSvgOptions) => cropped(sheet, options, false, true);

/** For a thumbnail: square, no words at all. */
export const previewSvg = (sheet: DiagramSheet, options: DiagramSvgOptions) => cropped(sheet, options, true, false);
