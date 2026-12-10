/**
 * main.js
 *
 * Application entry point loaded by index.html.
 * Boots the game and displays any startup or WebGL errors on screen.
 */

import { startGame } from "./game.js";

function showStartupError(message) {
  const errorBox = document.getElementById("error");
  if (errorBox) {
    errorBox.hidden = false;
    errorBox.textContent =
      "Could not start the game: " + (message || "Unknown error");
  }
}

window.addEventListener("error", function onWindowError(event) {
  showStartupError(event.message || "Unknown script error");
});

window.addEventListener("unhandledrejection", function onUnhandledRejection(event) {
  const reason =
    event.reason && event.reason.message
      ? event.reason.message
      : String(event.reason);
  showStartupError(reason);
});

function bootstrap() {
  try {
    startGame();
  } catch (error) {
    console.error("Failed to start Ring-Out Sumo Arena:", error);
    showStartupError(error && error.message ? error.message : String(error));
  }
}

if (document.readyState === "loading") {
  document.addEventListener("DOMContentLoaded", bootstrap);
} else {
  bootstrap();
}
