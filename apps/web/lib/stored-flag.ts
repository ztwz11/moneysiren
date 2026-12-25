export interface FlagStorage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

const KEY_PREFIX = "moneysiren.ui.";

export function readStoredFlag(storage: () => FlagStorage, key: string): boolean | null {
  try {
    const value = storage().getItem(`${KEY_PREFIX}${key}`);

    return value === "1" ? true : value === "0" ? false : null;
  } catch {
    // Storage can be blocked; the page then keeps its default layout.
    return null;
  }
}

export function writeStoredFlag(storage: () => FlagStorage, key: string, value: boolean): void {
  try {
    storage().setItem(`${KEY_PREFIX}${key}`, value ? "1" : "0");
  } catch {
    // Storage can be blocked or full; the choice then lasts until the page reloads.
  }
}
