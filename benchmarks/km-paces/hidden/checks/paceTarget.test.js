import { describe, expect, it } from "vitest";
import { buildPaceZones, formatPace, paceTarget } from "../src/runPaces";

const zones = buildPaceZones({ distance: "5k", seconds: 1500 });

describe("paceTarget with a unit", () => {
  it("labels a single pace in kilometres", () => {
    for (const intensity of ["threshold", "interval", "race:10k"]) {
      const mi = paceTarget(zones, intensity);
      const km = paceTarget(zones, intensity, "km");
      expect(km.secPerMile).toBe(mi.secPerMile);
      expect(km.label).toBe(`${formatPace(mi.secPerMile, "km")}/km`);
    }
  });

  it("labels the easy range in kilometres", () => {
    const km = paceTarget(zones, "easy", "km");
    expect(km.secPerMile).toBe(paceTarget(zones, "easy").secPerMile);
    expect(km.label).toBe(`${formatPace(zones.easy.fast, "km")}\u2013${formatPace(zones.easy.slow, "km")}/km`);
  });

  it("is unchanged without a unit and with a unit it does not know", () => {
    const plain = paceTarget(zones, "threshold");
    expect(plain.label.endsWith("/mi")).toBe(true);
    expect(paceTarget(zones, "threshold", "mi")).toEqual(plain);
    expect(paceTarget(zones, "threshold", "parsec")).toEqual(plain);
    expect(paceTarget(null, "threshold", "km")).toBeNull();
  });
});
