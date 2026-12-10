/**
 * input.js
 *
 * Polls Xbox-style controllers via the Gamepad API and tracks held states
 * plus rising/falling button edges for every sumo move.
 */

const previous = new Map();

export function initInput() {
  window.addEventListener("gamepadconnected", function onGamepadConnected(event) {
    console.log(
      "Controller connected at index " +
        event.gamepad.index +
        ": " +
        event.gamepad.id +
        " (mapping=" +
        (event.gamepad.mapping || "raw") +
        ", buttons=" +
        event.gamepad.buttons.length +
        ", axes=" +
        event.gamepad.axes.length +
        ")"
    );
  });

  window.addEventListener("gamepaddisconnected", function onGamepadDisconnected(event) {
    console.log("Controller disconnected at index " + event.gamepad.index);
    previous.delete(event.gamepad.index);
  });
}

export function pollControllers() {
  const pads = navigator.getGamepads ? Array.from(navigator.getGamepads()) : [];
  const result = [];
  const connected = new Set();

  for (let i = 0; i < pads.length; i++) {
    const pad = pads[i];
    if (!pad || !pad.connected || !pad.buttons || pad.buttons.length < 4) {
      continue;
    }

    connected.add(pad.index);
    const old = previous.get(pad.index) || {};
    const pressed = pad.buttons.map(function mapPressed(button) {
      return Boolean(button && (button.pressed || button.value > 0.5));
    });

    // Unmapped Linux Bluetooth/evdev Xbox pads place RT on button 9 (BTN_TR2) and Start on 11 (BTN_START).
    const isXboxId = /xbox|microsoft|x-box|045e/i.test(pad.id || "");
    const isRawLinuxXbox =
      pad.mapping !== "standard" &&
      (pad.buttons.length >= 13 ||
        (pad.axes && pad.axes.length >= 6) ||
        (isXboxId && pad.buttons.length >= 12));

    const stickX = pad.axes && Number.isFinite(pad.axes[0]) ? pad.axes[0] : 0;
    const stickZ = pad.axes && Number.isFinite(pad.axes[1]) ? pad.axes[1] : 0;
    const stickLength = Math.hypot(stickX, stickZ);
    const stickStrength = stickLength > 0.2 ? Math.min(1, (stickLength - 0.2) / 0.8) : 0;

    // D-Pad fallback: standard buttons 12..15, or Linux evdev hat axes 6..7.
    let dpadX = (pressed[15] ? 1 : 0) - (pressed[14] ? 1 : 0);
    let dpadZ = (pressed[13] ? 1 : 0) - (pressed[12] ? 1 : 0);
    if (dpadX === 0 && dpadZ === 0 && isRawLinuxXbox && pad.axes && pad.axes.length >= 8) {
      const hatX = Number.isFinite(pad.axes[6]) ? pad.axes[6] : 0;
      const hatZ = Number.isFinite(pad.axes[7]) ? pad.axes[7] : 0;
      dpadX = Math.abs(hatX) > 0.5 ? Math.sign(hatX) : 0;
      dpadZ = Math.abs(hatZ) > 0.5 ? Math.sign(hatZ) : 0;
    }
    const dpadLength = Math.hypot(dpadX, dpadZ);

    let moveX = 0;
    let moveZ = 0;
    if (stickStrength > 0 && stickLength > 0) {
      moveX = (stickX / stickLength) * stickStrength;
      moveZ = (stickZ / stickLength) * stickStrength;
    } else if (dpadLength > 0) {
      moveX = dpadX / dpadLength;
      moveZ = dpadZ / dpadLength;
    }

    const aNow = Boolean(pressed[0]);
    const bNow = Boolean(pressed[1]);
    const xNow = isRawLinuxXbox ? Boolean(pressed[3] || pressed[2]) : Boolean(pressed[2]);
    const yNow = isRawLinuxXbox ? Boolean(pressed[4]) : Boolean(pressed[3]);
    const lbNow = isRawLinuxXbox ? Boolean(pressed[6]) : Boolean(pressed[4]);
    const rbNow = isRawLinuxXbox ? Boolean(pressed[7]) : Boolean(pressed[5]);
    const ltAxis =
      isRawLinuxXbox && pad.axes && pad.axes.length >= 6 && Number.isFinite(pad.axes[2])
        ? pad.axes[2] > 0.35
        : false;
    const rtAxis =
      isRawLinuxXbox && pad.axes && pad.axes.length >= 6 && Number.isFinite(pad.axes[5])
        ? pad.axes[5] > 0.35
        : false;
    const ltNow = isRawLinuxXbox ? Boolean(pressed[8] || ltAxis) : Boolean(pressed[6]);
    const rtNow = isRawLinuxXbox ? Boolean(pressed[9] || rtAxis) : Boolean(pressed[7]);
    const startNow = isRawLinuxXbox ? Boolean(pressed[11]) : Boolean(pressed[9]);

    const aPressed = aNow && !old.a;
    const grabPressed = yNow && !old.y;
    const xPressed = xNow && !old.x;
    const startPressed = startNow && !old.start;

    result.push({
      index: pad.index,
      id: pad.id || "Controller",
      x: moveX,
      z: moveZ,
      a: aPressed,
      joinPressed: aPressed || (bNow && !old.b) || xPressed || grabPressed || startPressed,
      bPressed: bNow && !old.b,
      bHeld: bNow,
      bReleased: !bNow && Boolean(old.b),
      brace: Boolean(xNow || ltNow),
      grab: grabPressed,
      dodge: lbNow && !old.lb,
      stomp: rbNow && !old.rb,
      slap: rtNow && !old.rt,
      start: startPressed
    });

    previous.set(pad.index, {
      a: aNow,
      b: bNow,
      x: xNow,
      y: yNow,
      lb: lbNow,
      rb: rbNow,
      rt: rtNow,
      start: startNow
    });
  }

  for (const index of previous.keys()) {
    if (!connected.has(index)) {
      previous.delete(index);
    }
  }

  return result;
}

/**
 * Triggers short controller vibration on impacts, throws, stomps, or ring-outs.
 */
export function rumbleController(padIndex, durationMs, weakMag, strongMag) {
  if (padIndex === null || padIndex === undefined || !navigator.getGamepads) {
    return;
  }

  const pads = navigator.getGamepads();
  const pad = pads[padIndex];
  if (!pad || !pad.connected || !pad.vibrationActuator) {
    return;
  }

  try {
    pad.vibrationActuator
      .playEffect("dual-rumble", {
        startDelay: 0,
        duration: durationMs || 140,
        weakMagnitude: weakMag !== undefined ? weakMag : 0.4,
        strongMagnitude: strongMag !== undefined ? strongMag : 0.7
      })
      .catch(function ignoreRumbleError() {});
  } catch (err) {
    // Ignore unsupported vibration drivers silently.
  }
}
