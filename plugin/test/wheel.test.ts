/// <reference types="node" />
// Run: npx -y tsx@4.19.2 test/wheel.test.ts
import assert from "node:assert/strict";
import { resolveWheelAction } from "../shared/wheel";

// 1. Default ("pan") mode: plain wheel / trackpad pans the canvas
{
  const pan = resolveWheelAction({ deltaX: 12, deltaY: 48 }, "pan");
  assert.deepEqual(pan, { kind: "pan", dx: -12, dy: -48 });

  // Line delta mode scales by 16 for panning
  const linePan = resolveWheelAction({ deltaX: 0, deltaY: 3, deltaMode: 1 }, "pan");
  assert.deepEqual(linePan, { kind: "pan", dx: -0, dy: -48 });

  // Shift + vertical mouse wheel pans horizontally
  const hPan = resolveWheelAction({ deltaX: 0, deltaY: 100, shiftKey: true }, "pan");
  assert.deepEqual(hPan, { kind: "pan", dx: -100, dy: 0 });

  // Zero delta is a no-op
  assert.deepEqual(resolveWheelAction({ deltaX: 0, deltaY: 0 }, "pan"), { kind: "noop" });
}

// 2. Ctrl/Cmd + wheel & trackpad pinch always zoom in both modes
{
  const pinchIn = resolveWheelAction({ deltaX: 0, deltaY: -6, ctrlKey: true }, "pan");
  assert.equal(pinchIn.kind, "zoom");
  assert.ok(pinchIn.kind === "zoom" && Math.abs(pinchIn.factor - Math.exp(6 * 0.0085)) < 1e-9);

  const pinchZoomMode = resolveWheelAction({ deltaX: 0, deltaY: 6, ctrlKey: true }, "zoom");
  assert.equal(pinchZoomMode.kind, "zoom");
  assert.ok(pinchZoomMode.kind === "zoom" && Math.abs(pinchZoomMode.factor - Math.exp(-6 * 0.0085)) < 1e-9);

  // Discrete Ctrl + mouse wheel uses controlled wheel sensitivity (not overly jumpy pinch curve)
  const ctrlWheelOut = resolveWheelAction({ deltaX: 0, deltaY: 100, ctrlKey: true }, "pan");
  assert.equal(ctrlWheelOut.kind, "zoom");
  assert.ok(ctrlWheelOut.kind === "zoom" && ctrlWheelOut.factor > 0.75 && ctrlWheelOut.factor < 0.85);
}

// 3. "zoom" mode: plain vertical wheel zooms symmetrically around the pointer
{
  const zoomIn = resolveWheelAction({ deltaX: 0, deltaY: -100 }, "zoom");
  const zoomOut = resolveWheelAction({ deltaX: 0, deltaY: 100 }, "zoom");
  assert.equal(zoomIn.kind, "zoom");
  assert.equal(zoomOut.kind, "zoom");
  assert.ok(zoomIn.kind === "zoom" && zoomIn.factor > 1.2 && zoomIn.factor < 1.3);
  assert.ok(zoomOut.kind === "zoom" && zoomOut.factor > 0.75 && zoomOut.factor < 0.85);
  assert.ok(zoomIn.kind === "zoom" && zoomOut.kind === "zoom" && Math.abs(zoomIn.factor * zoomOut.factor - 1) < 1e-9);

  // Firefox line-mode mouse wheel (3 lines per notch) produces comparable smooth zoom step
  const ffZoomIn = resolveWheelAction({ deltaX: 0, deltaY: -3, deltaMode: 1 }, "zoom");
  assert.equal(ffZoomIn.kind, "zoom");
  assert.ok(ffZoomIn.kind === "zoom" && ffZoomIn.factor > 1.18 && ffZoomIn.factor < 1.3);

  // Shift + vertical wheel lets users pan horizontally in Zoom mode
  const shiftPan = resolveWheelAction({ deltaX: 0, deltaY: 80, shiftKey: true }, "zoom");
  assert.deepEqual(shiftPan, { kind: "pan", dx: -80, dy: 0 });

  // Pure horizontal wheel/swipe still pans horizontally instead of doing nothing
  const horizPan = resolveWheelAction({ deltaX: 45, deltaY: 0 }, "zoom");
  assert.deepEqual(horizPan, { kind: "pan", dx: -45, dy: 0 });

  // Zero delta is a no-op
  assert.deepEqual(resolveWheelAction({ deltaX: 0, deltaY: 0 }, "zoom"), { kind: "noop" });
}

console.log("wheel tests passed");
