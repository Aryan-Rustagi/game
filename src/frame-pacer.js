/**
 * frame-pacer.js
 *
 * requestAnimationFrame follows the display refresh rate. This pacer caps
 * rendering to 60 or 30 FPS (or leaves it uncapped) while simulation and
 * controller polling continue on every browser callback.
 */

export function createFramePacer(initialLimit) {
  let interval = initialLimit > 0 ? 1000 / initialLimit : 0;
  let nextFrame = null;

  return {
    setLimit: function setLimit(limit) {
      interval = limit > 0 ? 1000 / limit : 0;
      nextFrame = null;
    },
    reset: function reset() {
      nextFrame = null;
    },
    shouldRender: function shouldRender(time) {
      if (!interval) {
        return true;
      }
      if (nextFrame === null || time - nextFrame > interval * 4) {
        nextFrame = time + interval;
        return true;
      }
      if (time + 0.01 < nextFrame) {
        return false;
      }
      // Advance on a stable timeline instead of accumulating scheduling drift.
      do {
        nextFrame += interval;
      } while (nextFrame <= time);
      return true;
    }
  };
}
