import { describe, expect, it } from "vitest";
import { clipToRect, insidePolygon, visibilityPolygon, type Segment } from "./vision";

describe("clipToRect", () => {
  // Le même mur ; un trou à cheval sur lui (x 3 à 7, y 0 à 2) : on n'en voit que la moitié gauche.
  const seen = visibilityPolygon(2.5, 5, [[5, 0, 5, 4], [5, 6, 5, 10]], 10, 10);
  const part = clipToRect(seen, { x: 3, y: 0, w: 4, h: 2 });

  it("garde ce qui est vu dans le trou", () => {
    expect(insidePolygon([4, 1], part)).toBe(true);
    expect(insidePolygon([6, 1], part)).toBe(false);
    expect(insidePolygon([4, 3], part)).toBe(false);
  });

  it("rien quand ils ne se touchent pas", () => {
    expect(clipToRect(seen, { x: 7, y: 0, w: 2, h: 2 })).toEqual([]);
  });
});

describe("visibilityPolygon", () => {
  // Carte 10 x 10, mur vertical en x = 5 avec une ouverture entre y = 4 et 6.
  const walls: Segment[] = [[5, 0, 5, 4], [5, 6, 5, 10]];
  const seen = visibilityPolygon(2.5, 5, walls, 10, 10);

  it("voit sa pièce", () => {
    expect(insidePolygon([1, 1], seen)).toBe(true);
    expect(insidePolygon([4.5, 9], seen)).toBe(true);
  });

  it("voit par l'ouverture, pas à travers le mur", () => {
    expect(insidePolygon([8, 5], seen)).toBe(true);
    expect(insidePolygon([8, 1], seen)).toBe(false);
    expect(insidePolygon([8, 9], seen)).toBe(false);
  });

  it("une porte fermée bouche l'ouverture", () => {
    const closed = visibilityPolygon(2.5, 5, [...walls, [5, 4, 5, 6]], 10, 10);
    expect(insidePolygon([8, 5], closed)).toBe(false);
    expect(insidePolygon([1, 1], closed)).toBe(true);
  });
});
