/**
 * Pure canvas mouse-wheel / trackpad gesture resolver supporting both
 * Scroll ("pan") and Zoom ("zoom") wheel modes across Chrome, Safari, Firefox, and Electron.
 */

export const WHEEL_MODES = ["pan", "zoom"] as const;
export type WheelMode = (typeof WHEEL_MODES)[number];

export interface WheelDeltaInput {
  deltaX: number;
  deltaY: number;
  deltaMode?: number;
  ctrlKey?: boolean;
  metaKey?: boolean;
  shiftKey?: boolean;
}

export type WheelAction =
  | { kind: "pan"; dx: number; dy: number }
  | { kind: "zoom"; factor: number }
  | { kind: "noop" };

/**
 * Resolves a wheel / trackpad gesture into a canvas pan or zoom action.
 *
 * - `mode === "pan"` (Scroll / Pan mode, default):
 *   - Plain wheel or two-finger scroll pans the canvas (`Shift + vertical wheel` pans horizontally).
 *   - `Ctrl/Cmd + wheel` or trackpad pinch zooms around the pointer.
 * - `mode === "zoom"` (Zoom mode):
 *   - Plain vertical wheel zooms smoothly around the pointer.
 *   - `Ctrl/Cmd + wheel` or trackpad pinch also zooms around the pointer.
 *   - `Shift + wheel` or pure horizontal scroll (`deltaY === 0`) pans the canvas.
 */
export function resolveWheelAction(input: WheelDeltaInput, mode: WheelMode = "pan"): WheelAction {
  const deltaMode = input.deltaMode ?? 0;
  const lineScale = deltaMode === 1 ? 16 : deltaMode === 2 ? 240 : 1;
  const dx = input.deltaX * lineScale;
  const dy = input.deltaY * lineScale;
  const ctrl = Boolean(input.ctrlKey);
  const meta = Boolean(input.metaKey);
  const shift = Boolean(input.shiftKey);

  const zoomBy = (usePinchSensitivity: boolean): WheelAction => {
    if (input.deltaY === 0) return { kind: "noop" };
    if (usePinchSensitivity) {
      const clamped = Math.max(-120, Math.min(120, dy));
      return { kind: "zoom", factor: Math.exp(-clamped * 0.0085) };
    }
    const zoomLineScale = deltaMode === 1 ? 32 : deltaMode === 2 ? 240 : 1;
    const zoomDy = Math.max(-140, Math.min(140, input.deltaY * zoomLineScale));
    return { kind: "zoom", factor: Math.exp(-zoomDy * 0.0022) };
  };

  const panAction = (): WheelAction => {
    if (shift && dx === 0 && dy !== 0) {
      return { kind: "pan", dx: -dy, dy: 0 };
    }
    if (dx === 0 && dy === 0) return { kind: "noop" };
    return { kind: "pan", dx: -dx, dy: -dy };
  };

  // Trackpad pinch (browsers set ctrlKey without metaKey and emit small pixel deltas) or Ctrl/Cmd + wheel always zooms.
  if (ctrl || meta) {
    const isTrackpadPinch = ctrl && !meta && deltaMode === 0 && Math.abs(input.deltaY) < 35;
    return zoomBy(isTrackpadPinch);
  }

  if (mode === "zoom") {
    if (shift) return panAction();
    if (dy === 0 && dx !== 0) return { kind: "pan", dx: -dx, dy: 0 };
    return zoomBy(false);
  }

  return panAction();
}
