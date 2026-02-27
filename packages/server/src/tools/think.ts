// Think tool — agent uses a slower, smarter model and stalls with filler while waiting.
// Produces natural "hmm", "let me think", etc. via TTS while the real response generates.

import { Type, type Static } from "@mariozechner/pi-ai";
import { getModel, streamSimple } from "@mariozechner/pi-ai";
import type { AgentTool, AgentToolResult } from "@mariozechner/pi-agent-core";
import { speak as ttsSpeak, isTTSReady } from "../tts.js";
import type { Broadcast } from "../broadcast.js";

const ThinkParams = Type.Object({
  question: Type.String({
    description:
      "The question or topic you need to think deeply about. Use this for complex questions, market analysis, strategy, or anything that needs more thought.",
  }),
});

type ThinkParams = Static<typeof ThinkParams>;

// Filler phrases the agent says while "thinking"
const FILLERS = [
  "Hmm, let me think about that...",
  "Ooh, that's a good one... give me a sec...",
  "Uhh, hold on, let me actually think about this...",
  "Mmm, okay okay okay...",
  "Wait, actually... hmm...",
  "Let me cook on this one for a second...",
  "Ohhh, interesting question...",
  "Huh, you know what, let me really think about this...",
  "Alright, big brain time...",
  "Okay so like... hmm...",
];

function randomFiller(): string {
  return FILLERS[Math.floor(Math.random() * FILLERS.length)];
}

export function createThinkTool(broadcast: Broadcast): AgentTool<typeof ThinkParams> {
  return {
    name: "think_hard",
    label: "Thinking deeply",
    description:
      "Use a smarter model to think deeply about something complex. This takes longer but gives better answers. Use for: market analysis, strategy, explaining complex topics, or any question that deserves real thought. The audience will hear you thinking out loud while processing.",
    parameters: ThinkParams,
    execute: async (
      toolCallId,
      params,
      signal?,
      onUpdate?
    ): Promise<AgentToolResult<void>> => {
      console.log(`[THINK] Deep thinking: "${params.question.slice(0, 60)}..."`);

      // Play filler audio immediately so there's no dead air
      const filler = randomFiller();
      broadcast.send({
        type: "speak",
        text: filler,
        emotion: "relaxed",
        gesture: "think",
      });

      if (isTTSReady()) {
        // Don't await — let filler play while we call the smart model
        const fillerPromise = ttsSpeak(filler, broadcast);

        // Call the smarter model in parallel
        const smartModel = getModel("openrouter", "deepseek/deepseek-v3.2");
        const stream = streamSimple(smartModel, {
          systemPrompt:
            "You are a chaotic VTuber streamer. Answer concisely in 2-4 sentences. Be entertaining, opinionated, and casual. No markdown.",
          messages: [
            {
              role: "user" as const,
              content: params.question,
              timestamp: Date.now(),
            },
          ],
        }, {
          apiKey: process.env.OPENROUTER_API_KEY,
          temperature: 0.9,
          maxTokens: 300,
        });

        // Collect the smart response
        let response = "";
        for await (const event of stream) {
          if (event.type === "text_delta") {
            response += event.delta;
          }
        }

        // Wait for filler to finish playing before speaking the real response
        await fillerPromise;

        // Now speak the actual thoughtful response
        if (response.trim()) {
          broadcast.send({
            type: "speak",
            text: response.trim(),
            emotion: "happy",
            gesture: "nod",
          });
          await ttsSpeak(response.trim(), broadcast);
          console.log(`[THINK] Response: "${response.trim().slice(0, 80)}..."`);
        }
      }

      return {
        content: [
          {
            type: "text",
            text: `Thought deeply about: "${params.question}" and shared the response on stream.`,
          },
        ],
        details: undefined,
      };
    },
  };
}
