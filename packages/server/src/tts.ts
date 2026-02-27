// TTS module — Kokoro text-to-speech with sentence-level streaming.
// Generates audio sentence by sentence so playback can start before full text is processed.

import { KokoroTTS } from "kokoro-js";
import type { Broadcast } from "./broadcast.js";

let tts: InstanceType<typeof KokoroTTS> | null = null;
let isLoading = false;

const VOICE = process.env.KOKORO_VOICE ?? "af_heart";
const SAMPLE_RATE = 24000;

export async function initTTS(): Promise<void> {
  if (tts || isLoading) return;
  isLoading = true;
  console.log("[TTS] Loading Kokoro model (q4, CPU)...");
  const start = Date.now();
  tts = await KokoroTTS.from_pretrained("onnx-community/Kokoro-82M-v1.0-ONNX", {
    dtype: "q4" as any,
    device: "cpu" as any,
  });
  console.log(`[TTS] Model loaded in ${((Date.now() - start) / 1000).toFixed(1)}s`);
  console.log(`[TTS] Voice: ${VOICE}`);
  isLoading = false;

  // Pre-generate filler clips in background
  pregenFillers().catch((err) => console.error("[TTS] Filler pregen error:", err.message));
}

// Split text into sentences for streaming generation
function splitSentences(text: string): string[] {
  // Split on sentence-ending punctuation followed by space or end-of-string
  const raw = text.match(/[^.!?]*[.!?]+[\s]?|[^.!?]+$/g);
  if (!raw) return [text];
  return raw.map((s) => s.trim()).filter((s) => s.length > 0);
}

// Convert Float32Array PCM to 16-bit PCM Buffer for transmission
function float32ToInt16Buffer(float32: Float32Array): Buffer {
  const int16 = new Int16Array(float32.length);
  for (let i = 0; i < float32.length; i++) {
    const s = Math.max(-1, Math.min(1, float32[i]));
    int16[i] = s < 0 ? s * 0x8000 : s * 0x7fff;
  }
  return Buffer.from(int16.buffer);
}

export interface SpeechResult {
  audio: Buffer; // 16-bit PCM
  sampleRate: number;
  durationMs: number;
}

// Generate speech for a single text, streaming sentence by sentence to broadcast
export async function speak(
  text: string,
  broadcast: Broadcast
): Promise<SpeechResult | null> {
  if (!tts) {
    console.warn("[TTS] Model not loaded, call initTTS() first");
    return null;
  }

  const sentences = splitSentences(text);
  const allAudio: Float32Array[] = [];
  let totalSamples = 0;

  for (const sentence of sentences) {
    if (sentence.length < 2) continue;

    const start = Date.now();
    const result = await tts.generate(sentence, { voice: VOICE } as any);
    const audio = result.audio as Float32Array;
    const genTime = Date.now() - start;
    const audioDuration = (audio.length / SAMPLE_RATE) * 1000;

    console.log(
      `[TTS] "${sentence.slice(0, 40)}${sentence.length > 40 ? "..." : ""}" — ${genTime}ms gen, ${audioDuration.toFixed(0)}ms audio`
    );

    allAudio.push(audio);
    totalSamples += audio.length;

    // Send this sentence's audio chunk to clients immediately
    const pcmBuffer = float32ToInt16Buffer(audio);
    broadcast.send({
      type: "audio" as any,
      sampleRate: SAMPLE_RATE,
      samples: pcmBuffer.toString("base64"),
      durationMs: audioDuration,
    });
  }

  // Combine all audio
  const combined = new Float32Array(totalSamples);
  let offset = 0;
  for (const chunk of allAudio) {
    combined.set(chunk, offset);
    offset += chunk.length;
  }

  return {
    audio: float32ToInt16Buffer(combined),
    sampleRate: SAMPLE_RATE,
    durationMs: (totalSamples / SAMPLE_RATE) * 1000,
  };
}

/** Generate and send TTS for a single sentence */
export async function speakSentence(
  sentence: string,
  broadcast: Broadcast
): Promise<void> {
  if (!tts || sentence.length < 2) return;

  const start = Date.now();
  const result = await tts.generate(sentence, { voice: VOICE } as any);
  const audio = result.audio as Float32Array;
  const genTime = Date.now() - start;
  const audioDuration = (audio.length / SAMPLE_RATE) * 1000;

  console.log(
    `[TTS] "${sentence.slice(0, 40)}${sentence.length > 40 ? "..." : ""}" — ${genTime}ms gen, ${audioDuration.toFixed(0)}ms audio`
  );

  const pcmBuffer = float32ToInt16Buffer(audio);
  broadcast.send({
    type: "audio" as any,
    sampleRate: SAMPLE_RATE,
    samples: pcmBuffer.toString("base64"),
    durationMs: audioDuration,
  });
}

// --- Filler audio cache ---
// Pre-generated short clips to play immediately while waiting for slower models

const FILLERS = [
  "Hmm,",
  "Uhh,",
  "Oh,",
  "Ahh,",
  "Erm,",
  "So,",
  "Well,",
  "Okay so,",
  "Ooh,",
  "Huh,",
  "Right,",
  "Let me think,",
  "Ha,",
  "Oh wait,",
  "Hmm okay,",
];

interface FillerClip {
  phrase: string;
  pcm: Buffer;
  durationMs: number;
}

let fillerClips: FillerClip[] = [];

/** Pre-generate all filler clips. Call after TTS model is loaded. */
export async function pregenFillers(): Promise<void> {
  if (!tts) return;
  console.log(`[TTS] Pre-generating ${FILLERS.length} filler clips...`);
  const start = Date.now();

  for (const phrase of FILLERS) {
    const result = await tts.generate(phrase, { voice: VOICE } as any);
    const audio = result.audio as Float32Array;
    fillerClips.push({
      phrase,
      pcm: float32ToInt16Buffer(audio),
      durationMs: (audio.length / SAMPLE_RATE) * 1000,
    });
  }

  console.log(`[TTS] ${fillerClips.length} fillers ready (${((Date.now() - start) / 1000).toFixed(1)}s)`);
}

/** Send a random filler clip to clients. Returns the duration so caller can account for it. */
export function sendFiller(broadcast: Broadcast): number {
  if (fillerClips.length === 0) return 0;
  const clip = fillerClips[Math.floor(Math.random() * fillerClips.length)];
  console.log(`[TTS] Filler: "${clip.phrase}" (${clip.durationMs.toFixed(0)}ms)`);
  broadcast.send({
    type: "audio" as any,
    sampleRate: SAMPLE_RATE,
    samples: clip.pcm.toString("base64"),
    durationMs: clip.durationMs,
  });
  return clip.durationMs;
}

export function isTTSReady(): boolean {
  return tts !== null;
}
