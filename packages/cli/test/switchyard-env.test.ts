import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { accessFor } from "../src/setup.js";

const KEY = "sk-sy-0a1b2c3d4e5f.a-secret-switchyard-made";
const dataDir = async (): Promise<string> => mkdtemp(path.join(tmpdir(), "ensemble-env-test-"));

describe("Switchyard named where the app is started", () => {
  it("is set up from SWITCHYARD_URL and SWITCHYARD_API_KEY together", async () => {
    const { access } = await accessFor(await dataDir(), { SWITCHYARD_URL: "http://switchyard:8080/v1/", SWITCHYARD_API_KEY: KEY });
    expect(access.services.find((service) => service.id === "switchyard")).toMatchObject({
      kind: "switchyard",
      name: "Switchyard",
      address: "http://switchyard:8080/v1",
      key: "environment",
      removable: false,
    });
    expect(access.canRun).toBe(true);
  });

  it("is refused at start when only one of the two is set, or the address is not one", async () => {
    await expect(accessFor(await dataDir(), { SWITCHYARD_API_KEY: KEY })).rejects.toThrow(/SWITCHYARD_URL/);
    await expect(accessFor(await dataDir(), { SWITCHYARD_URL: "http://switchyard:8080/v1" })).rejects.toThrow(/SWITCHYARD_API_KEY/);
    await expect(accessFor(await dataDir(), { SWITCHYARD_URL: "switchyard:8080", SWITCHYARD_API_KEY: KEY })).rejects.toThrow(/address in full/);
  });

  it("is not there when neither is set", async () => {
    const { access } = await accessFor(await dataDir(), {});
    expect(access.services.map((service) => service.id)).toEqual(["ollama"]);
  });
});
