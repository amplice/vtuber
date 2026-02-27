// Director — proactive behavior engine. Periodically evaluates stream state
// and prompts the agent to act when idle. This is what makes the VTuber
// feel alive rather than just a chatbot waiting for input.

import type { Agent } from "@mariozechner/pi-agent-core";
import type { Broadcast } from "./broadcast.js";
import { getMood } from "./persona.js";
import { getNextHeadline } from "./news-fetcher.js";
import { setModelMode } from "./agent.js";

export interface DirectorConfig {
  agent: Agent;
  broadcast: Broadcast;
  /** Minimum seconds between heartbeats (default: 45) */
  minInterval?: number;
  /** Maximum seconds between heartbeats (default: 120) */
  maxInterval?: number;
}

// Activity prompts — speak-only, no terminal (terminal causes multi-turn spirals)
const IDLE_ACTIVITIES = [
  "Use speak to share a hot take about AI or tech. Short and spicy.",
  "Use speak to ask the audience a question — something fun or weird.",
  "Use speak to tell a quick joke or one-liner.",
  "Use speak to rate something random on a scale of 1-10.",
  "Use speak to wonder about something out loud. Be curious.",
  "Use speak to roast yourself or say something self-deprecating and funny.",
  "Use speak to share an unpopular opinion about something.",
  "Use speak to start a would-you-rather for chat.",
  "NEWS_HEADLINE", // placeholder — replaced at runtime with a real cached headline
  "Use speak to complain about something minor in a funny way.",
  "Use speak to say something completely unhinged and disconnected from reality.",
  "Use speak to argue with an imaginary person in chat.",
  "Use speak to rank something niche that nobody asked about.",
];

const LOW_ENERGY_ACTIVITIES = [
  "Use speak to yawn and say something chill about how late it feels.",
  "Use run_command to check 'date', then use speak to comment on the time.",
  "Use speak to share a relaxed thought about life on the internet.",
];

export class Director {
  private agent: Agent;
  private broadcast: Broadcast;
  private minInterval: number;
  private maxInterval: number;
  private timer: ReturnType<typeof setTimeout> | null = null;
  private startTime: number;
  private lastSpeechTime: number;
  private lastActivity: string = "starting up";
  private recentTopics: string[] = [];
  private usedActivities: Set<number> = new Set();
  private enabled: boolean = false;

  constructor(config: DirectorConfig) {
    this.agent = config.agent;
    this.broadcast = config.broadcast;
    this.minInterval = (config.minInterval ?? 45) * 1000;
    this.maxInterval = (config.maxInterval ?? 120) * 1000;
    this.startTime = Date.now();
    this.lastSpeechTime = Date.now();
  }

  /** Start the director heartbeat loop */
  start(): void {
    if (this.enabled) return;
    this.enabled = true;
    this.startTime = Date.now();
    this.lastSpeechTime = Date.now();
    console.log("[DIRECTOR] Started — will prompt agent when idle");
    this.scheduleNext();
  }

  /** Stop the director */
  stop(): void {
    this.enabled = false;
    if (this.timer) {
      clearTimeout(this.timer);
      this.timer = null;
    }
    console.log("[DIRECTOR] Stopped");
  }

  /** Call this whenever the agent speaks or acts */
  noteActivity(activity: string): void {
    this.lastSpeechTime = Date.now();
    this.lastActivity = activity;
  }

  /** Track conversation topics for context */
  noteTopic(topic: string): void {
    this.recentTopics.push(topic);
    if (this.recentTopics.length > 5) {
      this.recentTopics.shift();
    }
  }

  private scheduleNext(): void {
    if (!this.enabled) return;
    const delay = this.minInterval + Math.random() * (this.maxInterval - this.minInterval);
    this.timer = setTimeout(() => this.heartbeat(), delay);
  }

  private pickActivity(): string {
    const mood = getMood();
    const pool = mood.energy < 0.3 ? LOW_ENERGY_ACTIVITIES : IDLE_ACTIVITIES;

    // Try to avoid repeating activities
    let idx: number;
    let attempts = 0;
    do {
      idx = Math.floor(Math.random() * pool.length);
      attempts++;
    } while (this.usedActivities.has(idx) && attempts < pool.length);

    this.usedActivities.add(idx);
    if (this.usedActivities.size >= pool.length) {
      this.usedActivities.clear();
    }

    let activity = pool[idx];

    // Replace news placeholder with a real cached headline
    if (activity === "NEWS_HEADLINE") {
      const headline = getNextHeadline();
      if (headline) {
        activity = `Use speak to react to this news headline: "[${headline.source}] ${headline.title}". Give a short hot take.`;
      } else {
        // No cached headlines available — fall back to a different activity
        activity = "Use speak to share a hot take about something in tech. Short and spicy.";
      }
    }

    return activity;
  }

  private async heartbeat(): Promise<void> {
    if (!this.enabled) return;

    // Only prompt if the agent is idle
    if (this.agent.state.isStreaming) {
      this.scheduleNext();
      return;
    }

    const silenceSeconds = Math.floor((Date.now() - this.lastSpeechTime) / 1000);

    // If it's been less than 30 seconds since last speech, skip
    if (silenceSeconds < 30) {
      this.scheduleNext();
      return;
    }

    const activity = this.pickActivity();

    // Clear message history before Director prompts to prevent stale context buildup.
    // Each Director heartbeat is a fresh interaction.
    this.agent.state.messages = [];

    const directorPrompt = `You are live on stream and have been quiet for a while. Do something entertaining NOW. Remember: you MUST use tool calls — plain text is not shown to viewers.

${activity}`;

    console.log(`[DIRECTOR] Heartbeat — silence: ${silenceSeconds}s, activity: "${activity.slice(0, 60)}..."`);

    // Broadcast to UI so operator can see director prompts
    this.broadcast.send({
      type: "director",
      activity,
      silenceSeconds,
    });

    try {
      // Fast model for director — autonomous stuff doesn't need the personality overhead
      setModelMode(this.agent, "fast", this.broadcast);
      this.agent.prompt(directorPrompt).catch((err) => {
        console.error("[DIRECTOR] Prompt error:", err.message);
      });
    } catch (err: any) {
      console.error("[DIRECTOR] Error:", err.message);
    }

    this.scheduleNext();
  }
}
