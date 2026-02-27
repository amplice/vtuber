// WebSocket broadcast — sends messages to all connected browser clients (avatar, terminal, overlay).

import { WebSocketServer, WebSocket } from "ws";

export interface SpeakMessage {
  type: "speak";
  text: string;
  emotion: string;
  gesture: string | null;
}

export interface EmotionMessage {
  type: "emotion";
  value: string;
}

export interface TerminalOutputMessage {
  type: "terminal_output";
  data: string;
}

export interface AudioMessage {
  type: "audio";
  sampleRate: number;
  samples: string; // base64-encoded 16-bit PCM
  durationMs: number;
}

export interface StateMessage {
  type: "state";
  activity: string;
  mood: { energy: number; valence: number; current: string };
}

export interface DirectorMessage {
  type: "director";
  activity: string;
  silenceSeconds: number;
}

export type BroadcastMessage =
  | SpeakMessage
  | EmotionMessage
  | TerminalOutputMessage
  | AudioMessage
  | StateMessage
  | DirectorMessage;

export class Broadcast {
  private clients: Set<WebSocket> = new Set();
  private wss: WebSocketServer;

  constructor(wss: WebSocketServer) {
    this.wss = wss;
    wss.on("connection", (ws) => {
      this.clients.add(ws);
      ws.on("close", () => this.clients.delete(ws));
      ws.on("error", () => this.clients.delete(ws));
    });
  }

  send(message: BroadcastMessage): void {
    const data = JSON.stringify(message);
    for (const client of this.clients) {
      if (client.readyState === WebSocket.OPEN) {
        client.send(data);
      }
    }
  }

  get connectionCount(): number {
    return this.clients.size;
  }
}
