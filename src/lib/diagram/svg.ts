import type { Diagram } from "./compose";
import { ROW_HEIGHT, LABEL_WEIGHT } from "./labels";
import type { Point } from "./lattice";
import { pathData } from "./paths";
import type { DiagramSheet, PlacedWater } from "./sheet";

export const INK = "#141414";
const PAPER_DOT = "#ffffff";

export function escapeXml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;");
}

const f = (n: number) => String(Number(n.toFixed(1)));

/** Perceived lightness from 0 to 1, to tell which dot shows up on a line. */
export function lightness(hex: string): number {
  const match = /^#?([0-9a-f]{3}|[0-9a-f]{6})$/i.exec(hex.trim());
  if (!match) return 0.5;
  const full = match[1].length === 3 ? [...match[1]].map((c) => c + c).join("") : match[1];
  const [r, g, b] = [0, 2, 4].map((i) => {
    const c = parseInt(full.slice(i, i + 2), 16) / 255;
    return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

/** Black dots, except on a line too dark to show them. */
export const dotColor = (line: string) => (lightness(line) < 0.09 ? PAPER_DOT : INK);

export type DiagramSvgOptions = { fontFamily: string };

export function diagramLines({ lines, lineWidth }: Diagram): string {
  return lines
    .map(({ corners, color }) => `<path d="${pathData(corners)}" fill="none" stroke="${escapeXml(color)}" stroke-width="${f(lineWidth)}"/>`)
    .join("\n");
}

export function diagramDots({ lines, stops, dotRadius }: Diagram): string {
  const dots = lines.flatMap(({ dots: own, color }) => own.map((dot) => ({ ...dot, color })));
  return dots
    .filter(
      // Where lines cross at a stop their dots can all but coincide. The one on the
      // line drawn on top stands for both; two half-hidden dots would read as a smudge.
      ({ node, at }, i) =>
        !dots.some((over, j) => j > i && over.node === node && Math.hypot(over.at[0] - at[0], over.at[1] - at[1]) < dotRadius * 1.4)
    )
    .map(
      ({ node, at, color }) =>
        `<circle cx="${f(at[0])}" cy="${f(at[1])}" r="${f(stops[node].hidden ? dotRadius * 0.6 : dotRadius)}" fill="${dotColor(color)}"/>`
    )
    .join("\n");
}

export function diagramLabels({ stops, fontSize }: Diagram, { fontFamily }: DiagramSvgOptions): string {
  const names = stops.flatMap(({ label }) => {
    if (!label) return [];
    // Each row sits on its own baseline, so no viewer has to agree on what "middle" means.
    const rows = label.rows.map(
      (row, i) => `<tspan x="${f(label.x)}" y="${f(label.top + fontSize * (0.74 + ROW_HEIGHT * i))}">${escapeXml(row)}</tspan>`
    );
    return [`<text text-anchor="${label.align}">${rows.join("")}</text>`];
  });
  return `<g font-family="${fontFamily}" font-size="${f(fontSize)}" font-weight="${LABEL_WEIGHT}" fill="${INK}">\n${names.join("\n")}\n</g>`;
}

const LAND = "#f4f1e9";
const WATER = "#cbd8dc";
const WATER_INK = "#5f7a83";
const SHEET = "#ffffff";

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

export function sheetWater(water: PlacedWater, { fontFamily }: DiagramSvgOptions): string {
  const open = (points: Point[], radius: number) =>
    pathData(points.map((at, i) => ({ at, radius: i === 0 || i === points.length - 1 ? 0 : radius })));
  const parts: string[] = [];
  if (water.areas.length > 0) {
    parts.push(`<path d="${water.areas.map((ring) => ringData(ring, water.radius)).join("")}" fill="${WATER}" fill-rule="evenodd"/>`);
  }
  for (const { points, width } of water.rivers) {
    parts.push(`<path d="${open(points, Math.max(water.radius, width * 0.9))}" fill="none" stroke="${WATER}" stroke-width="${f(width)}"/>`);
  }
  for (const { points, width } of water.strips) {
    parts.push(`<path d="${open(points, width / 2)}" fill="none" stroke="${LAND}" stroke-width="${f(width)}" stroke-linecap="square"/>`);
  }
  for (const { text, at, turn, size } of water.names) {
    const [x, y] = at.map(f);
    parts.push(
      `<text transform="translate(${x} ${y}) rotate(${f(turn)})" y="${f(size * 0.35)}" text-anchor="middle" font-family="${fontFamily}" font-size="${f(size)}" letter-spacing="${f(size * 0.06)}" fill="${WATER_INK}">${escapeXml(text)}</text>`
    );
  }
  return parts.join("\n");
}

/** The whole sheet as one self-contained SVG. */
export function sheetSvg(sheet: DiagramSheet, options: DiagramSvgOptions): string {
  const { widthPx, heightPx, diagram, window, water, texts, rules, key } = sheet;
  const box = `x="${f(window.minX)}" y="${f(window.minY)}" width="${f(window.maxX - window.minX)}" height="${f(window.maxY - window.minY)}"`;
  const parts = [
    `<rect width="${widthPx}" height="${heightPx}" fill="${SHEET}"/>`,
    `<clipPath id="map-window"><rect ${box}/></clipPath>`,
    `<g clip-path="url(#map-window)">\n<rect ${box} fill="${LAND}"/>`,
    water ? sheetWater(water, options) : "",
    "</g>",
    diagramLines(diagram),
    diagramDots(diagram),
    diagramLabels(diagram, options),
    ...rules.map(({ x, y, width, height }) => `<rect x="${f(x)}" y="${f(y)}" width="${f(width)}" height="${f(height)}" fill="${INK}"/>`),
    ...key.flatMap(({ color, x, y, length, lineWidth }) => [
      `<rect x="${f(x)}" y="${f(y - lineWidth / 2)}" width="${f(length)}" height="${f(lineWidth)}" fill="${escapeXml(color)}"/>`,
      ...[0.2, 0.8].map((share) => `<circle cx="${f(x + length * share)}" cy="${f(y)}" r="${f(lineWidth * 0.31)}" fill="${dotColor(color)}"/>`),
    ]),
    `<g font-family="${options.fontFamily}" fill="${INK}">`,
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
  const { diagram, water } = sheet;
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
    `<rect x="${f(x)}" y="${f(y)}" width="${f(width)}" height="${f(height)}" fill="${LAND}"/>`,
    water ? sheetWater(withNames ? water : { ...water, names: [] }, options) : "",
    diagramLines(diagram),
    diagramDots(diagram),
    withNames ? diagramLabels(diagram, options) : "",
  ];
  const size = square ? ' width="100%" height="100%"' : "";
  return `<svg xmlns="http://www.w3.org/2000/svg"${size} viewBox="${[x, y, width, height].map(f).join(" ")}" preserveAspectRatio="xMidYMid meet">\n${parts.filter(Boolean).join("\n")}\n</svg>`;
}

/** For a chat card: names, no title or key. */
export const cardSvg = (sheet: DiagramSheet, options: DiagramSvgOptions) => cropped(sheet, options, false, true);

/** For a thumbnail: square, no words at all. */
export const previewSvg = (sheet: DiagramSheet, options: DiagramSvgOptions) => cropped(sheet, options, true, false);
