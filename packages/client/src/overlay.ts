// Stream overlay — shows current state, activity, recent chat.

import { WsClient, type ServerMessage } from "./ws.js";

const activityEl = document.getElementById("activity") as HTMLDivElement;
const moodEl = document.getElementById("mood") as HTMLDivElement;
const ws = new WsClient();

ws.onMessage((msg: ServerMessage) => {
  if (msg.type === "state") {
    activityEl.textContent = msg.activity;
    moodEl.textContent = `${msg.mood.current} (energy: ${msg.mood.energy.toFixed(1)})`;
  }
  if (msg.type === "speak") {
    // Show recent speech in overlay
    const speechEl = document.getElementById("recent-speech") as HTMLDivElement;
    const line = document.createElement("p");
    line.textContent = msg.text;
    line.className = "speech-line";
    speechEl.appendChild(line);

    // Keep only last 5
    while (speechEl.children.length > 5) {
      speechEl.removeChild(speechEl.firstChild!);
    }
  }
});
