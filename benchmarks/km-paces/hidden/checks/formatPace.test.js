import { describe, expect, it } from "vitest";
import { formatPace } from "../src/runPaces";

describe("formatPace with a unit", () => {
  it("gives the pace per kilometre for the same speed", () => {
    expect(formatPace(483, "km")).toBe("5:00");
    expect(formatPace(1609.344, "km")).toBe("16:40");
    expect(formatPace(600, "km")).toBe("6:13");
  });

  it("is unchanged without a unit, with mi, and with a unit it does not know", () => {
    expect(formatPace(483)).toBe("8:03");
    expect(formatPace(483, "mi")).toBe("8:03");
    expect(formatPace(483, "furlong")).toBe("8:03");
  });

  it("still returns an empty string for a pace that is not usable", () => {
    expect(formatPace(0, "km")).toBe("");
    expect(formatPace(-5, "km")).toBe("");
    expect(formatPace(undefined, "km")).toBe("");
  });
});
