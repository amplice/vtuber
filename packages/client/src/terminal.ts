// Terminal display — receives terminal output from server and renders in xterm.js.
// xterm.js will be added as a dependency later. For now, uses a simple pre-based display.

import { WsClient, type ServerMessage } from "./ws.js";

const output = document.getElementById("terminal-output") as HTMLPreElement;
const ws = new WsClient();

const MAX_LINES = 500;
let lineCount = 0;

ws.onMessage((msg: ServerMessage) => {
  if (msg.type === "terminal_output") {
    output.textContent += msg.data;
    lineCount += msg.data.split("\n").length - 1;

    // Trim old lines if too many
    if (lineCount > MAX_LINES) {
      const lines = output.textContent!.split("\n");
      output.textContent = lines.slice(lines.length - MAX_LINES).join("\n");
      lineCount = MAX_LINES;
    }

    // Auto-scroll
    output.scrollTop = output.scrollHeight;
  }
});
