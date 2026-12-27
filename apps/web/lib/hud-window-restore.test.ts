import { describe, expect, it, vi } from "vitest";
import { restoreHudGeometry, type HudWindowRestoreState } from "./hud-window-restore";

function fixture() {
  const state = { position: { x: -240, y: 120 }, size: { width: 680, height: 720 } };
  return {
    state,
    snapshot: { current: state as HudWindowRestoreState | null },
    window: { setSize: vi.fn().mockResolvedValue(undefined), setPosition: vi.fn().mockResolvedValue(undefined), setFocus: vi.fn().mockResolvedValue(undefined) },
  };
}

describe("HUD geometry restoration", () => {
  it("restores the original physical geometry, including a secondary monitor position", async () => {
    const f = fixture();
    expect(await restoreHudGeometry(f.window, f.snapshot)).toBe(true);
    expect(f.window.setSize).toHaveBeenCalledWith(f.state.size);
    expect(f.window.setPosition).toHaveBeenCalledWith(f.state.position);
    expect(f.snapshot.current).toBeNull();
  });

  it.each(["setSize", "setPosition"] as const)("retains a retryable snapshot when %s fails", async (operation) => {
    const f = fixture();
    f.window[operation].mockRejectedValueOnce(new Error("fake IPC failure"));
    expect(await restoreHudGeometry(f.window, f.snapshot)).toBe(false);
    expect(f.snapshot.current).toBe(f.state);
    expect(await restoreHudGeometry(f.window, f.snapshot)).toBe(true);
    expect(f.snapshot.current).toBeNull();
  });

  it("does not lose state while the native window is unavailable", async () => {
    const f = fixture();
    expect(await restoreHudGeometry(null, f.snapshot)).toBe(false);
    expect(f.snapshot.current).toBe(f.state);
  });

  it("finishes geometry restoration even when focus is denied", async () => {
    const f = fixture();
    f.window.setFocus.mockRejectedValue(new Error("fake focus failure"));
    expect(await restoreHudGeometry(f.window, f.snapshot)).toBe(true);
    expect(f.snapshot.current).toBeNull();
  });

  it("does not resize an already full HUD on repeated reopen events", async () => {
    const f = fixture();
    f.snapshot.current = null;
    expect(await restoreHudGeometry(f.window, f.snapshot)).toBe(true);
    expect(f.window.setSize).not.toHaveBeenCalled();
  });
});
