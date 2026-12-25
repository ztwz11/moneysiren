"use client";

import { useCallback, useEffect, useState } from "react";
import { readStoredFlag, writeStoredFlag } from "../lib/stored-flag";

const localStorageAccess = () => window.localStorage;

/** A boolean UI choice kept in this browser. It is read after mount so server and client markup match. */
export function useStoredFlag(key: string, defaultValue: boolean): [boolean, (value: boolean) => void] {
  const [value, setValue] = useState(defaultValue);

  useEffect(() => {
    const stored = readStoredFlag(localStorageAccess, key);

    if (stored !== null) {
      setValue(stored);
    }
  }, [key]);

  const update = useCallback((next: boolean) => {
    setValue(next);
    writeStoredFlag(localStorageAccess, key, next);
  }, [key]);

  return [value, update];
}
