import { describe, expect, it } from "vitest";
import { secPerKm } from "../src/runPaces";

describe("secPerKm", () => {
  it("converts seconds per mile to seconds per kilometre", () => {
    expect(secPerKm(1609.344)).toBeCloseTo(1000, 6);
    expect(secPerKm(483)).toBeCloseTo(300.12, 2);
  });

  it("returns null for zero, a negative number or NaN", () => {
    expect(secPerKm(0)).toBeNull();
    expect(secPerKm(-300)).toBeNull();
    expect(secPerKm(Number.NaN)).toBeNull();
  });
});
