// Streaming TTS pipeline — intercepts LLM tool call deltas to start TTS
// generation as soon as a sentence boundary is detected, before the tool executes.
//
// Flow:
// 1. Agent streams speak tool call arguments as JSON deltas
// 2. This module extracts the "text" field incrementally
// 3. On each sentence boundary, TTS generation fires immediately
// 4. When the speak tool's execute() runs, it calls waitAndFinish()
//    which handles any remaining text and waits for all audio to complete

import type { Agent, AgentEvent } from "@mariozechner/pi-agent-core";
import type { AssistantMessageEvent, ToolCall } from "@mariozechner/pi-ai";
import { isTTSReady, speakSentence } from "./tts.js";
import type { Broadcast } from "./broadcast.js";

interface SpeakState {
  sentToTTS: number;
  ttsPromises: Promise<void>[];
  extractedText: string;
}

export class StreamingTTS {
  private broadcast: Broadcast;

  // Active streaming state (for the tool currently being streamed)
  private jsonBuffer = "";
  private extractedText = "";
  private sentToTTS = 0;
  private isSpeak = false;
  private ttsPromises: Promise<void>[] = [];
  private activeContentIndex = -1;

  // Saved state from a completed speak tool — survives reset() from subsequent tools
  private completedState: SpeakState | null = null;

  constructor(broadcast: Broadcast) {
    this.broadcast = broadcast;
  }

  /** Attach to agent event stream */
  attach(agent: Agent): void {
    agent.subscribe((event: AgentEvent) => {
      if (event.type !== "message_update") return;
      const e = event.assistantMessageEvent;

      switch (e.type) {
        case "toolcall_start":
          this.onToolcallStart(e);
          break;
        case "toolcall_delta":
          this.onToolcallDelta(e);
          break;
        case "toolcall_end":
          this.onToolcallEnd(e);
          break;
      }
    });
  }

  private resetActive(): void {
    this.jsonBuffer = "";
    this.extractedText = "";
    this.sentToTTS = 0;
    this.isSpeak = false;
    this.ttsPromises = [];
    this.activeContentIndex = -1;
  }

  private onToolcallStart(e: Extract<AssistantMessageEvent, { type: "toolcall_start" }>): void {
    // Save current speak state before resetting (if another tool starts mid-response)
    if (this.isSpeak && this.ttsPromises.length > 0) {
      this.completedState = {
        sentToTTS: this.sentToTTS,
        ttsPromises: [...this.ttsPromises],
        extractedText: this.extractedText,
      };
    }

    this.resetActive();
    this.activeContentIndex = e.contentIndex;

    // Check ONLY the content item at this contentIndex
    const content = e.partial.content;
    const currentItem = content[e.contentIndex];
    if (currentItem && "name" in currentItem && (currentItem as ToolCall).name === "speak") {
      this.isSpeak = true;
      console.log("[STREAM-TTS] Speak tool detected, streaming TTS enabled");
    }
  }

  private onToolcallDelta(e: Extract<AssistantMessageEvent, { type: "toolcall_delta" }>): void {
    if (!this.isSpeak || e.contentIndex !== this.activeContentIndex) return;
    if (!isTTSReady()) return;

    this.jsonBuffer += e.delta;

    // Extract the "text" field value from the growing JSON buffer
    const match = this.jsonBuffer.match(/"text"\s*:\s*"((?:[^"\\]|\\.)*)(")?/);
    if (!match) return;

    const rawText = match[1]
      .replace(/\\"/g, '"')
      .replace(/\\n/g, "\n")
      .replace(/\\\\/g, "\\");

    if (rawText.length <= this.extractedText.length) return;
    this.extractedText = rawText;

    this.trySendSentences();
  }

  private onToolcallEnd(e: Extract<AssistantMessageEvent, { type: "toolcall_end" }>): void {
    if (!this.isSpeak || e.contentIndex !== this.activeContentIndex) return;

    // Final text from parsed arguments
    const finalText = e.toolCall.arguments?.text;
    if (finalText) {
      this.extractedText = finalText;
    }

    // Save state so waitAndFinish can use it even if another tool starts
    this.completedState = {
      sentToTTS: this.sentToTTS,
      ttsPromises: [...this.ttsPromises],
      extractedText: this.extractedText,
    };
  }

  private trySendSentences(): void {
    const unsent = this.extractedText.substring(this.sentToTTS);
    const sentenceRegex = /[^.!?]*[.!?]+[\s]?/g;
    let match;
    let lastEnd = 0;

    while ((match = sentenceRegex.exec(unsent)) !== null) {
      const sentence = match[0].trim();
      if (sentence.length >= 2) {
        console.log(`[STREAM-TTS] Firing TTS for: "${sentence.slice(0, 60)}${sentence.length > 60 ? "..." : ""}"`);
        const p = speakSentence(sentence, this.broadcast).catch((err) => {
          console.error("[STREAM-TTS] TTS error:", err.message);
        });
        this.ttsPromises.push(p);
      }
      lastEnd = match.index + match[0].length;
    }

    if (lastEnd > 0) {
      this.sentToTTS += lastEnd;
    }
  }

  /**
   * Called by the speak tool's execute(). Returns true if streaming TTS
   * handled this speak call (caller should skip its own TTS).
   * Sends any remaining un-TTS'd text and waits for all audio to finish.
   */
  async waitAndFinish(fullText: string): Promise<boolean> {
    // Use completed state if available, else active state
    const state = this.completedState ??
      (this.isSpeak ? { sentToTTS: this.sentToTTS, ttsPromises: this.ttsPromises, extractedText: this.extractedText } : null);

    if (!state || state.ttsPromises.length === 0) {
      // Streaming TTS never fired — let the speak tool do regular TTS
      this.completedState = null;
      return false;
    }

    // Send any remaining text that wasn't caught by sentence detection
    const remaining = fullText.substring(state.sentToTTS).trim();
    if (remaining.length >= 2 && isTTSReady()) {
      console.log(`[STREAM-TTS] Final chunk: "${remaining.slice(0, 60)}${remaining.length > 60 ? "..." : ""}"`);
      state.ttsPromises.push(
        speakSentence(remaining, this.broadcast).catch((err) => {
          console.error("[STREAM-TTS] TTS error:", err.message);
        })
      );
    }

    // Wait for all TTS chunks to complete
    console.log(`[STREAM-TTS] Waiting for ${state.ttsPromises.length} TTS chunks...`);
    await Promise.all(state.ttsPromises);

    this.completedState = null;
    return true;
  }
}
