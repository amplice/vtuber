// Entry point — HTTP server, WebSocket server, and agent initialization.

import "dotenv/config";
import express from "express";
import cors from "cors";
import { createServer } from "http";
import { WebSocketServer } from "ws";
import { Broadcast } from "./broadcast.js";
import { createAgent, setModelMode } from "./agent.js";
import { decayMood, getMood, setMemoryContextProvider } from "./persona.js";
import { initTTS, isTTSReady } from "./tts.js";
import { Director } from "./director.js";
import {
  initMemory,
  startSession,
  endSession,
  logChat,
  addObservation,
  closeMemory,
  getMemoryContext,
  getRecentObservations,
} from "./memory.js";
import { startNewsFetcher, stopNewsFetcher } from "./news-fetcher.js";

const PORT = parseInt(process.env.PORT ?? "3000", 10);
const WS_PORT = parseInt(process.env.WS_PORT ?? "3001", 10);

// --- HTTP Server (API + static files later) ---
const app = express();
app.use(cors());
app.use(express.json());
const httpServer = createServer(app);

// --- WebSocket Server (browser clients: avatar, terminal, overlay) ---
const wss = new WebSocketServer({ port: WS_PORT, host: "0.0.0.0" });
const broadcast = new Broadcast(wss);

console.log(`[WS] WebSocket server listening on port ${WS_PORT}`);

// --- Memory ---
initMemory();
setMemoryContextProvider(getMemoryContext);
const sessionId = startSession();

// --- Agent ---
const agent = createAgent({ broadcast });

// --- Director (proactive behavior) ---
const director = new Director({ agent, broadcast, minInterval: 45, maxInterval: 120 });

// Wire agent events to director + memory
agent.subscribe((event) => {
  if (event.type === "tool_execution_start") {
    director.noteActivity(`tool:${event.toolName}`);
  }
});

// Health check
app.get("/health", (_req, res) => {
  res.json({
    status: "ok",
    streaming: agent.state.isStreaming,
    connections: broadcast.connectionCount,
    mood: getMood(),
    ttsReady: isTTSReady(),
  });
});

// Send a prompt to the agent (for testing / manual control)
app.post("/prompt", async (req, res) => {
  const { message } = req.body;
  if (!message || typeof message !== "string") {
    res.status(400).json({ error: "message is required" });
    return;
  }

  logChat("user", message);

  try {
    if (agent.state.isStreaming) {
      // Interrupt whatever the agent is doing (e.g. Director terminal spiral)
      // Steer takes priority over current activity
      setModelMode(agent, "creative", broadcast);
      agent.steer({
        role: "user",
        content: message,
        timestamp: Date.now(),
      });
      res.json({ status: "steering" });
    } else {
      // Creative model for viewer chat — personality matters, filler buys time
      setModelMode(agent, "creative", broadcast);
      agent.prompt(message).catch((err) => {
        console.error("[AGENT] Prompt error:", err);
      });
      res.json({ status: "processing" });
    }
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

// Steer the agent (high-priority interrupt)
app.post("/steer", async (req, res) => {
  const { message } = req.body;
  if (!message || typeof message !== "string") {
    res.status(400).json({ error: "message is required" });
    return;
  }

  if (agent.state.isStreaming) {
    agent.steer({
      role: "user",
      content: message,
      timestamp: Date.now(),
    });
    res.json({ status: "steering" });
  } else {
    agent.prompt(message).catch((err) => {
      console.error("[AGENT] Steer-prompt error:", err);
    });
    res.json({ status: "processing" });
  }
});

// Director controls
app.post("/director/start", (_req, res) => {
  director.start();
  res.json({ status: "started" });
});

app.post("/director/stop", (_req, res) => {
  director.stop();
  res.json({ status: "stopped" });
});

// Memory API
app.get("/memory/observations", (_req, res) => {
  res.json(getRecentObservations(20));
});

app.post("/memory/observe", (req, res) => {
  const { category, content, importance } = req.body;
  if (!category || !content) {
    res.status(400).json({ error: "category and content required" });
    return;
  }
  addObservation(category, content, importance ?? 5);
  res.json({ status: "saved" });
});

// --- Mood decay + state broadcast loop ---
let lastMoodUpdate = Date.now();
setInterval(() => {
  const now = Date.now();
  const delta = (now - lastMoodUpdate) / 1000;
  decayMood(delta);
  lastMoodUpdate = now;

  // Broadcast state to overlay and other clients
  const mood = getMood();
  broadcast.send({
    type: "state",
    activity: agent.state.isStreaming ? "thinking..." : "idle",
    mood,
  });
}, 5000);

// --- Start ---
httpServer.listen(PORT, async () => {
  console.log(`[HTTP] Server listening on port ${PORT}`);
  console.log(`[WS]   WebSocket on port ${WS_PORT}`);
  console.log("");

  // Load TTS model in background (takes ~3s)
  initTTS().catch((err) => {
    console.error("[TTS] Failed to load:", err.message);
  });

  // Start news fetcher (every 30 min, first fetch immediate)
  startNewsFetcher(30);

  // Start director after TTS is loading
  director.start();

  console.log("Test with:");
  console.log(`  curl -X POST http://localhost:${PORT}/prompt -H "Content-Type: application/json" -d '{"message":"Introduce yourself to the stream"}'`);
  console.log("");
});

// --- Graceful shutdown ---
process.on("SIGINT", () => {
  console.log("\n[SHUTDOWN] Saving session...");
  director.stop();
  stopNewsFetcher();
  endSession("Session ended by operator");
  closeMemory();
  process.exit(0);
});

process.on("SIGTERM", () => {
  director.stop();
  stopNewsFetcher();
  endSession("Session terminated");
  closeMemory();
  process.exit(0);
});

// --- Stdin for local testing ---
if (process.stdin.isTTY) {
  const readline = await import("readline");
  const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
  rl.setPrompt("you> ");
  rl.prompt();
  rl.on("line", async (line) => {
    const trimmed = line.trim();
    if (!trimmed) {
      rl.prompt();
      return;
    }
    if (agent.state.isStreaming) {
      agent.followUp({
        role: "user",
        content: trimmed,
        timestamp: Date.now(),
      });
      console.log("(queued as follow-up)");
    } else {
      agent.prompt(trimmed).catch((err) => {
        console.error("[AGENT] Error:", err);
      });
    }
    // Re-prompt after agent finishes
    agent.waitForIdle().then(() => {
      console.log("");
      rl.prompt();
    });
  });
}
