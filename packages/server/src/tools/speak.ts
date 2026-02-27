// Speak tool — the agent's primary output. Sends text + emotion to TTS and avatar.
// TTS is handled by StreamingTTS when possible (starts during LLM streaming).
// Falls back to sequential TTS if streaming didn't kick in.

import { Type, type Static } from "@mariozechner/pi-ai";
import type { AgentTool, AgentToolResult } from "@mariozechner/pi-agent-core";
import { getMood, updateMood } from "../persona.js";
import { speak as ttsSpeak, isTTSReady } from "../tts.js";
import type { Broadcast } from "../broadcast.js";
import type { StreamingTTS } from "../streaming-tts.js";

const SpeakParams = Type.Object({
  text: Type.String({ description: "What to say out loud. ONE sentence only." }),
  emotion: Type.Optional(
    Type.String({
      description:
        "Emotion to display: happy, angry, sad, relaxed, surprised, neutral",
    })
  ),
  gesture: Type.Optional(
    Type.String({
      description:
        "Optional gesture: nod, wave, shrug, think, celebrate, facepalm, lean_forward, headtilt, reject, smug",
    })
  ),
});

type SpeakParams = Static<typeof SpeakParams>;

const EMOTION_MOOD_MAP: Record<string, { energy: number; valence: number }> = {
  happy: { energy: 0.1, valence: 0.2 },
  angry: { energy: 0.2, valence: -0.3 },
  sad: { energy: -0.2, valence: -0.2 },
  relaxed: { energy: -0.1, valence: 0.1 },
  surprised: { energy: 0.3, valence: 0.1 },
  neutral: { energy: 0, valence: 0 },
};

export function createSpeakTool(
  broadcast: Broadcast,
  streamingTTS?: StreamingTTS
): AgentTool<typeof SpeakParams> {
  return {
    name: "speak",
    label: "Speaking",
    description:
      "Say something out loud on stream. This is your primary way of communicating with viewers. Always use this tool to talk.",
    parameters: SpeakParams,
    execute: async (
      toolCallId,
      params,
      signal?,
      onUpdate?
    ): Promise<AgentToolResult<void>> => {
      const emotion = params.emotion ?? "neutral";
      const gesture = params.gesture;

      // Update mood based on emotion
      const m = getMood();
      const moodDelta = EMOTION_MOOD_MAP[emotion];
      if (moodDelta) {
        updateMood({
          energy: m.energy + moodDelta.energy,
          valence: m.valence + moodDelta.valence,
          current: emotion,
        });
      }

      // Send emotion/gesture to avatar immediately (before TTS generation)
      broadcast.send({
        type: "speak",
        text: params.text,
        emotion,
        gesture: gesture ?? null,
      });

      console.log(`[SPEAK] [${emotion}] ${params.text}`);

      // Try streaming TTS first (may have already started during LLM streaming)
      let handled = false;
      if (streamingTTS) {
        handled = await streamingTTS.waitAndFinish(params.text);
      }

      // Fallback: sequential TTS if streaming didn't handle it
      if (!handled && isTTSReady()) {
        await ttsSpeak(params.text, broadcast);
      }

      return {
        content: [{ type: "text", text: `Delivered to stream. Do NOT call speak again — wait for the next viewer message or director prompt.` }],
        details: undefined,
      };
    },
  };
}
