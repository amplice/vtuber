// Memory — SQLite-backed persistence for session logs, observations, and context.
// Provides short-term recall (what happened this session) and long-term memory
// (observations from past sessions injected into system prompt).

import Database from "better-sqlite3";
import path from "path";
import fs from "fs";

const DB_PATH = process.env.MEMORY_DB ?? path.join(process.cwd(), "data", "memory.db");

let db: Database.Database;

export function initMemory(): void {
  // Ensure data directory exists
  const dir = path.dirname(DB_PATH);
  if (!fs.existsSync(dir)) {
    fs.mkdirSync(dir, { recursive: true });
  }

  db = new Database(DB_PATH);
  db.pragma("journal_mode = WAL");

  // Create tables
  db.exec(`
    CREATE TABLE IF NOT EXISTS sessions (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      started_at TEXT NOT NULL DEFAULT (datetime('now')),
      ended_at TEXT,
      summary TEXT,
      highlight TEXT
    );

    CREATE TABLE IF NOT EXISTS observations (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      session_id INTEGER,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      category TEXT NOT NULL,
      content TEXT NOT NULL,
      importance INTEGER DEFAULT 5,
      FOREIGN KEY (session_id) REFERENCES sessions(id)
    );

    CREATE TABLE IF NOT EXISTS chat_log (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      session_id INTEGER,
      timestamp TEXT NOT NULL DEFAULT (datetime('now')),
      role TEXT NOT NULL,
      content TEXT NOT NULL,
      FOREIGN KEY (session_id) REFERENCES sessions(id)
    );

    CREATE INDEX IF NOT EXISTS idx_observations_category ON observations(category);
    CREATE INDEX IF NOT EXISTS idx_observations_importance ON observations(importance DESC);
    CREATE INDEX IF NOT EXISTS idx_chat_log_session ON chat_log(session_id);
  `);

  console.log(`[MEMORY] Database initialized at ${DB_PATH}`);
}

// --- Session Management ---

let currentSessionId: number | null = null;

export function startSession(): number {
  const result = db.prepare("INSERT INTO sessions DEFAULT VALUES").run();
  currentSessionId = result.lastInsertRowid as number;
  console.log(`[MEMORY] Session ${currentSessionId} started`);
  return currentSessionId;
}

export function endSession(summary?: string): void {
  if (!currentSessionId) return;
  db.prepare(
    "UPDATE sessions SET ended_at = datetime('now'), summary = ? WHERE id = ?"
  ).run(summary ?? null, currentSessionId);
  console.log(`[MEMORY] Session ${currentSessionId} ended`);
  currentSessionId = null;
}

export function getSessionId(): number | null {
  return currentSessionId;
}

// --- Observations ---

export function addObservation(
  category: string,
  content: string,
  importance: number = 5
): void {
  db.prepare(
    "INSERT INTO observations (session_id, category, content, importance) VALUES (?, ?, ?, ?)"
  ).run(currentSessionId, category, content, Math.min(10, Math.max(1, importance)));
}

export function getRecentObservations(limit: number = 20): Array<{
  category: string;
  content: string;
  importance: number;
  created_at: string;
}> {
  return db
    .prepare(
      "SELECT category, content, importance, created_at FROM observations ORDER BY importance DESC, created_at DESC LIMIT ?"
    )
    .all(limit) as any[];
}

export function getObservationsByCategory(
  category: string,
  limit: number = 10
): Array<{ content: string; importance: number; created_at: string }> {
  return db
    .prepare(
      "SELECT content, importance, created_at FROM observations WHERE category = ? ORDER BY created_at DESC LIMIT ?"
    )
    .all(category, limit) as any[];
}

// --- Chat Log ---

export function logChat(role: string, content: string): void {
  db.prepare(
    "INSERT INTO chat_log (session_id, role, content) VALUES (?, ?, ?)"
  ).run(currentSessionId, role, content);
}

export function getRecentChats(limit: number = 50): Array<{
  role: string;
  content: string;
  timestamp: string;
}> {
  return db
    .prepare(
      "SELECT role, content, timestamp FROM chat_log WHERE session_id = ? ORDER BY id DESC LIMIT ?"
    )
    .all(currentSessionId, limit) as any[];
}

// --- Memory Context for System Prompt ---

export function getMemoryContext(): string {
  const observations = getRecentObservations(15);
  if (observations.length === 0) return "";

  const lines = observations.map(
    (o) => `- [${o.category}] ${o.content}`
  );

  return `\n## Memory (from past sessions)\n${lines.join("\n")}`;
}

// --- Past Session Summaries ---

export function getPastSessionSummaries(limit: number = 5): Array<{
  id: number;
  started_at: string;
  summary: string | null;
}> {
  return db
    .prepare(
      "SELECT id, started_at, summary FROM sessions WHERE summary IS NOT NULL ORDER BY id DESC LIMIT ?"
    )
    .all(limit) as any[];
}

// --- Cleanup ---

export function closeMemory(): void {
  if (db) {
    db.close();
    console.log("[MEMORY] Database closed");
  }
}
