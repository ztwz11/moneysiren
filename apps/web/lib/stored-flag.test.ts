import { describe, expect, it } from "vitest";
import { readStoredFlag, writeStoredFlag, type FlagStorage } from "./stored-flag";

describe("stored UI flags", () => {
  it("remembers a choice and ignores unknown values", () => {
    const values = new Map<string, string>();
    const storage: FlagStorage = {
      getItem: (key) => values.get(key) ?? null,
      setItem: (key, value) => values.set(key, value),
    };

    expect(readStoredFlag(() => storage, "sidebar")).toBeNull();
    writeStoredFlag(() => storage, "sidebar", true);
    expect(readStoredFlag(() => storage, "sidebar")).toBe(true);
    writeStoredFlag(() => storage, "sidebar", false);
    expect(readStoredFlag(() => storage, "sidebar")).toBe(false);
    values.set("moneysiren.ui.sidebar", "maybe");
    expect(readStoredFlag(() => storage, "sidebar")).toBeNull();
  });

  it("keeps working when storage is blocked", () => {
    const blocked = (): FlagStorage => {
      throw new Error("blocked");
    };

    expect(readStoredFlag(blocked, "sidebar")).toBeNull();
    expect(() => writeStoredFlag(blocked, "sidebar", true)).not.toThrow();
  });
});
