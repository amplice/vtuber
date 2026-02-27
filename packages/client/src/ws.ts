// WebSocket client — connects to the server and dispatches messages.

export type ServerMessage =
  | { type: "speak"; text: string; emotion: string; gesture: string | null }
  | { type: "emotion"; value: string }
  | { type: "terminal_output"; data: string }
  | { type: "audio"; sampleRate: number; samples: string; durationMs: number }
  | { type: "state"; activity: string; mood: { energy: number; valence: number; current: string } };

type MessageHandler = (msg: ServerMessage) => void;

export class WsClient {
  private ws: WebSocket | null = null;
  private handlers: Set<MessageHandler> = new Set();
  private url: string;

  constructor(url: string = `ws://${window.location.hostname}:3001`) {
    this.url = url;
    this.connect();
  }

  private connect(): void {
    this.ws = new WebSocket(this.url);
    this.ws.onmessage = (event) => {
      try {
        const msg: ServerMessage = JSON.parse(event.data as string);
        for (const handler of this.handlers) {
          handler(msg);
        }
      } catch {
        // ignore parse errors
      }
    };
    this.ws.onclose = () => {
      // Reconnect after 2 seconds
      setTimeout(() => this.connect(), 2000);
    };
    this.ws.onerror = () => {
      this.ws?.close();
    };
  }

  onMessage(handler: MessageHandler): () => void {
    this.handlers.add(handler);
    return () => this.handlers.delete(handler);
  }
}
