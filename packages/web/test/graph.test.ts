import { describe, expect, it } from "vitest";
import type { WikiGraph } from "../src/data.js";
import { around, layout, neighbours, shortTitle } from "../src/know/graph.js";

const node = (id: string, degree: number, missing = false) => ({ id, title: id, missing, degree });
/** Two clusters joined by one link, and a page on its own. */
const graph: WikiGraph = {
  nodes: [node("a", 3), node("b", 2), node("c", 2), node("d", 3), node("e", 2), node("f", 2), node("alone", 0), node("ghost", 1, true)],
  edges: [
    { from: "a", to: "b" }, { from: "b", to: "c" }, { from: "c", to: "a" },
    { from: "d", to: "e" }, { from: "e", to: "f" }, { from: "f", to: "d" },
    { from: "a", to: "d" }, { from: "f", to: "ghost" },
  ],
};

describe("the wiki's graph", () => {
  it("puts every page inside the picture, on the display's grid, the same way every time", () => {
    const placed = layout(graph, 960, 540);
    expect(placed.map((p) => p.id)).toEqual(graph.nodes.map((n) => n.id));
    for (const p of placed) {
      // Clear of the edges, with room under each square for its name.
      expect(p.x).toBeGreaterThanOrEqual(84);
      expect(p.x).toBeLessThanOrEqual(876);
      expect(p.y).toBeGreaterThanOrEqual(24);
      expect(p.y).toBeLessThanOrEqual(492);
      expect(p.x % 3).toBe(0);
      expect(p.y % 3).toBe(0);
    }
    expect(layout(graph, 960, 540)).toEqual(placed);
    // No two pages land on the same spot.
    expect(new Set(placed.map((p) => `${p.x},${p.y}`)).size).toBe(placed.length);
  });

  it("draws pages that link to each other closer than pages that do not", () => {
    const at = new Map(layout(graph, 960, 540).map((p) => [p.id, p]));
    const far = (one: string, other: string): number => Math.hypot((at.get(one)?.x ?? 0) - (at.get(other)?.x ?? 0), (at.get(one)?.y ?? 0) - (at.get(other)?.y ?? 0));
    const linked = graph.edges.map((edge) => far(edge.from, edge.to));
    const mean = (values: number[]): number => values.reduce((sum, v) => sum + v, 0) / values.length;
    const apart = [far("b", "e"), far("c", "f"), far("b", "f"), far("c", "e"), far("alone", "a"), far("alone", "d")];
    expect(mean(linked)).toBeLessThan(mean(apart));
    // Pages are far enough apart to be told from each other and pressed.
    expect(Math.min(...graph.nodes.flatMap((a, i) => graph.nodes.slice(i + 1).map((b) => far(a.id, b.id))))).toBeGreaterThan(40);
  });

  it("copes with one page, with none, and with a link to nothing it knows", () => {
    expect(layout({ nodes: [], edges: [] }, 960, 540)).toEqual([]);
    expect(layout({ nodes: [node("only", 0)], edges: [] }, 960, 540)).toEqual([{ ...node("only", 0), x: 480, y: 540 }].map((p) => ({ ...p, y: 270 })));
    expect(layout({ nodes: [node("a", 1), node("b", 1)], edges: [{ from: "a", to: "nowhere" }, { from: "a", to: "a" }] }, 960, 540)).toHaveLength(2);
  });

  it("knows what is one step from a page", () => {
    expect([...neighbours(graph, "a")].sort()).toEqual(["b", "c", "d"]);
    expect([...neighbours(graph, "alone")]).toEqual([]);
    const local = around(graph, "f");
    expect(local.nodes.map((n) => n.id)).toEqual(["d", "e", "f", "ghost"]);
    expect(local.edges).toEqual([{ from: "d", to: "e" }, { from: "e", to: "f" }, { from: "f", to: "d" }, { from: "f", to: "ghost" }]);
  });

  it("cuts a long title after a whole word, and adds nothing to it", () => {
    expect(shortTitle("Testing")).toBe("Testing");
    expect(shortTitle("How Rami likes changes made")).toBe("How Rami likes changes");
    // What is drawn is always the start of the title, so it is part of the name the link is known by.
    for (const title of ["How Rami likes changes made", "Truncate counts the ellipsis as part of the limit", "Supercalifragilisticexpialidocious page"]) {
      expect(title.startsWith(shortTitle(title))).toBe(true);
      expect(shortTitle(title).length).toBeLessThanOrEqual(26);
    }
    expect(shortTitle("Supercalifragilisticexpialidocious page")).toBe("Supercalifragilisticexpia");
  });
});
