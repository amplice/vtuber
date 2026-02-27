// Core agent setup — creates and configures the Pi agent with tools and event handling.
// Uses two models: Gemini 2.5 Flash (fast, for chat) and Gemini 3 Flash (creative, for director).

import { getModel } from "@mariozechner/pi-ai";
import { Agent, type AgentEvent } from "@mariozechner/pi-agent-core";
import type { Message, Model } from "@mariozechner/pi-ai";
import { getSystemPrompt } from "./persona.js";
import { createSpeakTool } from "./tools/speak.js";
import { createTerminalTool } from "./tools/terminal.js";
import { createThinkTool } from "./tools/think.js";
import { createNewsTool } from "./tools/news.js";
import { StreamingTTS } from "./streaming-tts.js";
import { sendFiller } from "./tts.js";
import type { Broadcast } from "./broadcast.js";

export interface AgentConfig {
  broadcast: Broadcast;
}

// Two models: fast for reactive chat, creative for autonomous content
const MODEL_FAST = getModel("openrouter", "google/gemini-2.5-flash");
const MODEL_CREATIVE = getModel("openrouter", "google/gemini-3-flash-preview");

export type ModelMode = "fast" | "creative";

export function createAgent(config: AgentConfig): Agent {
  const { broadcast } = config;

  // Create streaming TTS pipeline
  const streamingTTS = new StreamingTTS(broadcast);

  // Create tools — speak tool gets streaming TTS reference
  const speakTool = createSpeakTool(broadcast, streamingTTS);
  const terminalTool = createTerminalTool(broadcast);
  const thinkTool = createThinkTool(broadcast);
  const newsTool = createNewsTool();

  const agent = new Agent({
    initialState: {
      systemPrompt: getSystemPrompt(),
      model: MODEL_FAST,
      thinkingLevel: "off",
      tools: [speakTool, terminalTool, thinkTool, newsTool],
      messages: [],
    },
    convertToLlm: (messages): Message[] => {
      return messages.filter(
        (m): m is Message =>
          "role" in m &&
          (m.role === "user" || m.role === "assistant" || m.role === "toolResult")
      );
    },
    getApiKey: async (provider: string) => {
      if (provider === "openrouter") {
        return process.env.OPENROUTER_API_KEY;
      }
      return undefined;
    },
    steeringMode: "one-at-a-time",
    followUpMode: "one-at-a-time",
  });

  // Attach streaming TTS to agent events
  streamingTTS.attach(agent);

  // Log agent events
  agent.subscribe((event: AgentEvent) => {
    switch (event.type) {
      case "agent_start":
        console.log("[AGENT] Started processing");
        break;
      case "agent_end":
        console.log("[AGENT] Finished processing");
        break;
      case "tool_execution_start":
        console.log(`[AGENT] Tool: ${event.toolName}`);
        break;
      case "message_update": {
        const e = event.assistantMessageEvent;
        if (e.type === "text_delta") {
          process.stdout.write(e.delta);
        }
        break;
      }
    }
  });

  return agent;
}

/**
 * Switch the agent's model and optionally play a filler clip.
 * "fast" = Gemini 2.5 Flash (chat responses)
 * "creative" = Gemini 3 Flash (director/autonomous, plays filler to buy time)
 */
export function setModelMode(agent: Agent, mode: ModelMode, broadcast: Broadcast): void {
  if (mode === "creative") {
    agent.setModel(MODEL_CREATIVE);
    sendFiller(broadcast);
    console.log("[AGENT] Model: Gemini 3 Flash (creative) + filler");
  } else {
    agent.setModel(MODEL_FAST);
    console.log("[AGENT] Model: Gemini 2.5 Flash (fast)");
  }
}
