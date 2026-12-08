import assert from "node:assert/strict";
import {
  createHoverPreviewController,
  HOVER_CLOSE_DELAY_MS,
  HOVER_OPEN_DELAY_MS,
  HOVER_SWITCH_DELAY_MS,
  type ChatDrawerState,
  type HoverPreviewTimers,
} from "../shared/hover-preview";

interface ScheduledTask {
  id: number;
  runAt: number;
  fn: () => void;
  canceled: boolean;
}

function createFakeClock() {
  let now = 0;
  let nextId = 1;
  const tasks: ScheduledTask[] = [];

  const timers: HoverPreviewTimers = {
    setTimeout(fn, ms) {
      const task: ScheduledTask = { id: nextId++, runAt: now + ms, fn, canceled: false };
      tasks.push(task);
      return task.id;
    },
    clearTimeout(handle) {
      const task = tasks.find((t) => t.id === handle);
      if (task) task.canceled = true;
    },
  };

  const advance = (ms: number) => {
    const target = now + ms;
    while (true) {
      const next = tasks
        .filter((t) => !t.canceled && t.runAt <= target)
        .sort((a, b) => a.runAt - b.runAt || a.id - b.id)[0];
      if (!next) break;
      now = next.runAt;
      next.canceled = true;
      next.fn();
    }
    now = target;
  };

  return { timers, advance };
}

function makeHarness() {
  const clock = createFakeClock();
  const history: Array<ChatDrawerState | null> = [];
  const ctrl = createHoverPreviewController({
    timers: clock.timers,
    onChange: (next) => history.push(next),
  });
  return { clock, history, ctrl };
}

// 1. Short hover below open delay cancels cleanly and never opens preview
{
  const { clock, history, ctrl } = makeHarness();
  ctrl.onCardHover("a1", true);
  clock.advance(HOVER_OPEN_DELAY_MS - 50);
  assert.equal(ctrl.getState(), null);
  ctrl.onCardHover("a1", false);
  clock.advance(2000);
  assert.equal(ctrl.getState(), null);
  assert.deepEqual(history, []);
}

// 2. Hovering >= HOVER_OPEN_DELAY_MS opens right-side preview; moving away retracts after close grace
{
  const { clock, history, ctrl } = makeHarness();
  ctrl.onCardHover("a1", true);
  clock.advance(HOVER_OPEN_DELAY_MS);
  assert.deepEqual(ctrl.getState(), { agentId: "a1", mode: "preview" });

  ctrl.onCardHover("a1", false);
  clock.advance(HOVER_CLOSE_DELAY_MS - 20);
  assert.deepEqual(ctrl.getState(), { agentId: "a1", mode: "preview" });
  clock.advance(20);
  assert.equal(ctrl.getState(), null);
  assert.deepEqual(history, [{ agentId: "a1", mode: "preview" }, null]);
}

// 3. Moving pointer from card into preview drawer keeps preview open; leaving drawer closes it
{
  const { clock, ctrl } = makeHarness();
  ctrl.onCardHover("a1", true);
  clock.advance(HOVER_OPEN_DELAY_MS);
  assert.deepEqual(ctrl.getState(), { agentId: "a1", mode: "preview" });

  // Leave card and cross canvas into preview drawer within grace window
  ctrl.onCardHover("a1", false);
  clock.advance(HOVER_CLOSE_DELAY_MS - 100);
  ctrl.onDrawerHover(true);
  clock.advance(2000);
  assert.deepEqual(ctrl.getState(), { agentId: "a1", mode: "preview" });

  // Leave drawer -> retracts after close grace
  ctrl.onDrawerHover(false);
  clock.advance(HOVER_CLOSE_DELAY_MS);
  assert.equal(ctrl.getState(), null);
}

// 4. Clicking card before dwell completes cancels preview timer and opens pinned immediately
{
  const { clock, history, ctrl } = makeHarness();
  ctrl.onCardHover("a1", true);
  clock.advance(300);
  ctrl.openPinned("a1");
  assert.deepEqual(ctrl.getState(), { agentId: "a1", mode: "pinned" });
  clock.advance(2000);
  ctrl.onCardHover("a1", false);
  clock.advance(2000);
  assert.deepEqual(ctrl.getState(), { agentId: "a1", mode: "pinned" });
  assert.deepEqual(history, [{ agentId: "a1", mode: "pinned" }]);
}

// 5. Confirming preview ("Open" button or clicking inside preview) pins it so moving away does not close it
{
  const { clock, ctrl } = makeHarness();
  ctrl.onCardHover("a1", true);
  clock.advance(HOVER_OPEN_DELAY_MS);
  assert.deepEqual(ctrl.getState(), { agentId: "a1", mode: "preview" });

  ctrl.onCardHover("a1", false);
  ctrl.onDrawerHover(true);
  ctrl.pinPreview();
  assert.deepEqual(ctrl.getState(), { agentId: "a1", mode: "pinned" });

  ctrl.onDrawerHover(false);
  clock.advance(2000);
  assert.deepEqual(ctrl.getState(), { agentId: "a1", mode: "pinned" });
}

// 6. Pinned drawer is never overwritten or closed when hovering other cards
{
  const { clock, ctrl } = makeHarness();
  ctrl.openPinned("a1");
  ctrl.onCardHover("a2", true);
  clock.advance(5000);
  assert.deepEqual(ctrl.getState(), { agentId: "a1", mode: "pinned" });
  ctrl.onCardHover("a2", false);
  clock.advance(5000);
  assert.deepEqual(ctrl.getState(), { agentId: "a1", mode: "pinned" });
}

// 7. Switching hover from card A to card B while previewing uses shorter switch delay
{
  const { clock, ctrl } = makeHarness();
  ctrl.onCardHover("a1", true);
  clock.advance(HOVER_OPEN_DELAY_MS);
  assert.deepEqual(ctrl.getState(), { agentId: "a1", mode: "preview" });

  ctrl.onCardHover("a1", false);
  clock.advance(100);
  ctrl.onCardHover("a2", true);
  clock.advance(HOVER_SWITCH_DELAY_MS - 10);
  assert.deepEqual(ctrl.getState(), { agentId: "a1", mode: "preview" });
  clock.advance(10);
  assert.deepEqual(ctrl.getState(), { agentId: "a2", mode: "preview" });
}

// 8. Grazing card B briefly while leaving card A still retracts preview A cleanly
{
  const { clock, ctrl } = makeHarness();
  ctrl.onCardHover("a1", true);
  clock.advance(HOVER_OPEN_DELAY_MS);
  assert.deepEqual(ctrl.getState(), { agentId: "a1", mode: "preview" });

  ctrl.onCardHover("a1", false);
  ctrl.onCardHover("a2", true);
  clock.advance(120);
  ctrl.onCardHover("a2", false);
  clock.advance(HOVER_CLOSE_DELAY_MS);
  assert.equal(ctrl.getState(), null);
}

// 9. Out-of-order leave from card A after entering card B does not cancel card B preview
{
  const { clock, ctrl } = makeHarness();
  ctrl.onCardHover("a1", true);
  ctrl.onCardHover("a2", true);
  ctrl.onCardHover("a1", false);
  clock.advance(HOVER_OPEN_DELAY_MS);
  assert.deepEqual(ctrl.getState(), { agentId: "a2", mode: "preview" });
}

// 10. Blocked state cancels pending timers and closes active preview, without closing pinned drawer
{
  const { clock, ctrl } = makeHarness();
  ctrl.onCardHover("a1", true);
  clock.advance(HOVER_OPEN_DELAY_MS);
  assert.deepEqual(ctrl.getState(), { agentId: "a1", mode: "preview" });

  ctrl.setBlocked(true);
  assert.equal(ctrl.getState(), null);

  // Hover while blocked does nothing
  ctrl.onCardHover("a2", true);
  clock.advance(3000);
  assert.equal(ctrl.getState(), null);

  // Unblocking + pinning + blocking preserves pinned drawer
  ctrl.setBlocked(false);
  ctrl.openPinned("a2");
  ctrl.setBlocked(true);
  assert.deepEqual(ctrl.getState(), { agentId: "a2", mode: "pinned" });
}

// 11. closePreview dismisses preview immediately without affecting pinned drawer
{
  const { clock, ctrl } = makeHarness();
  ctrl.onCardHover("a1", true);
  clock.advance(HOVER_OPEN_DELAY_MS);
  assert.deepEqual(ctrl.getState(), { agentId: "a1", mode: "preview" });
  ctrl.closePreview();
  assert.equal(ctrl.getState(), null);

  ctrl.openPinned("a1");
  ctrl.closePreview();
  assert.deepEqual(ctrl.getState(), { agentId: "a1", mode: "pinned" });
}

// 12. dispose cancels pending timers so unmounted controllers never emit
{
  const { clock, history, ctrl } = makeHarness();
  ctrl.onCardHover("a1", true);
  ctrl.dispose();
  clock.advance(5000);
  assert.deepEqual(history, []);
}

console.log("hover-preview.test.ts passed");
