export interface HudWindowRestoreState {
  position: unknown;
  size: unknown;
}

interface RestorableHudWindow {
  setPosition: (position: unknown) => Promise<void>;
  setSize: (size: unknown) => Promise<void>;
  setFocus: () => Promise<void>;
}

// Keep the snapshot until geometry restoration succeeds so a failed IPC can be retried.
export async function restoreHudGeometry(
  hudWindow: RestorableHudWindow | null,
  snapshot: { current: HudWindowRestoreState | null },
): Promise<boolean> {
  const state = snapshot.current;
  if (state === null) return true;
  if (hudWindow === null) return false;

  try {
    await hudWindow.setSize(state.size);
    await hudWindow.setPosition(state.position);
  } catch {
    return false;
  }
  snapshot.current = null;
  // Focus failure must not leave compact contents inside an already restored window.
  await hudWindow.setFocus().catch(() => undefined);
  return true;
}
