/**
 * The colours a sheet is printed in. One flat colour runs to every edge, with water a
 * second tone of it, so the lines and one big river shape are all there is to see.
 */

export type GroundId = "paper" | "sun" | "coral" | "sea" | "night";

export type Ground = {
  id: GroundId;
  name: string;
  land: string;
  water: string;
  /** Names, title and dots. Has to read on land and water alike, so those stay close in lightness. */
  ink: string;
  /** Quieter: a river's own name, the small print. */
  quiet: string;
};

export const GROUNDS: readonly Ground[] = [
  { id: "paper", name: "Paper", land: "#f4ebd9", water: "#a9d0da", ink: "#16202b", quiet: "#4b6f7c" },
  { id: "sun", name: "Sun", land: "#f8c537", water: "#fbe6ae", ink: "#1a1f33", quiet: "#8a6a14" },
  { id: "coral", name: "Coral", land: "#f47a5a", water: "#fbb99a", ink: "#1d1a2b", quiet: "#93402a" },
  { id: "sea", name: "Sea", land: "#125463", water: "#0b3c49", ink: "#f8eedb", quiet: "#7fb0b8" },
  { id: "night", name: "Night", land: "#2a3f8f", water: "#1b2c6b", ink: "#f8eedb", quiet: "#93a4dc" },
];

type Oklab = [number, number, number];

/** Red, green and blue from 0 to 1, or null for something that isn't a hex colour. */
function channels(hex: string): Oklab | null {
  const match = /^#?([0-9a-f]{3}|[0-9a-f]{6})$/i.exec(hex.trim());
  if (!match) return null;
  const full = match[1].length === 3 ? [...match[1]].map((c) => c + c).join("") : match[1];
  const linear = (i: number) => {
    const c = parseInt(full.slice(i, i + 2), 16) / 255;
    return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  };
  return [linear(0), linear(2), linear(4)];
}

/** Luminance from 0 to 1. Mid grey for anything unreadable. */
export function luminance(hex: string): number {
  const rgb = channels(hex);
  return rgb ? 0.2126 * rgb[0] + 0.7152 * rgb[1] + 0.0722 * rgb[2] : 0.5;
}

/** OKLab, where the distance between two colours is about how different they look. */
function oklab(hex: string): Oklab {
  const [r, g, b] = channels(hex) ?? [0.5, 0.5, 0.5];
  const l = Math.cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459945 * b);
  const m = Math.cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b);
  const s = Math.cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b);
  return [
    0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s,
    1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s,
    0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s,
  ];
}

export function difference(a: string, b: string): number {
  const [p, q] = [oklab(a), oklab(b)];
  return Math.hypot(p[0] - q[0], p[1] - q[1], p[2] - q[2]);
}

/** How far apart in lightness, from 1 to 21. */
export function contrast(a: string, b: string): number {
  const [x, y] = [luminance(a), luminance(b)];
  return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05);
}

/**
 * Lines cross water but run on land, so land is the one to stand out from. Two dark
 * colours merge sooner than two light ones as far apart.
 */
const CLEAR = { contrast: 3, onDark: 0.23, onLight: 0.155, water: 0.1 };

/** Whether a line can be told from the ground by its own colour, in lightness or in hue. */
export function showsUp(color: string, { land, water }: Ground): boolean {
  const clear = (behind: string, enough: number) => contrast(color, behind) >= CLEAR.contrast || difference(color, behind) >= enough;
  return clear(land, luminance(land) < 0.2 ? CLEAR.onDark : CLEAR.onLight) && clear(water, CLEAR.water);
}

/** How well a set of line colours shows up on a ground: as well as its worst line does. */
export function legibility(ground: Ground, colors: string[], hasWater: boolean): number {
  return Math.min(
    ...colors.map((color) => Math.min(difference(color, ground.land), hasWater ? difference(color, ground.water) * 1.15 : Infinity))
  );
}

/** Enough difference that more wouldn't be noticed. */
const PLENTY = 0.3;

/**
 * The ground a map's own lines show up best on. A map of one or two lines gets a
 * strong colour if its lines allow, because there is room to fill; a busy one needs calm.
 */
export function groundFor(colors: string[], hasWater: boolean): Ground {
  if (colors.length === 0) return GROUNDS[0];
  const few = new Set(colors).size <= 2;
  const liking: Record<GroundId, number> = few
    ? { sun: 0.06, coral: 0.03, night: 0.02, sea: 0.02, paper: 0 }
    : { paper: 0.12, sea: 0.02, night: 0, sun: 0, coral: 0 };
  const score = (ground: Ground) => Math.min(PLENTY, legibility(ground, colors, hasWater)) + liking[ground.id];
  return GROUNDS.reduce((best, ground) => (score(ground) > score(best) + 1e-9 ? ground : best));
}
