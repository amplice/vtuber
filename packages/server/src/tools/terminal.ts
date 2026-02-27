// Terminal tool — runs commands in Docker sandbox when available, falls back to local exec.

import { Type, type Static } from "@mariozechner/pi-ai";
import type { AgentTool, AgentToolResult } from "@mariozechner/pi-agent-core";
import { exec } from "child_process";
import { promisify } from "util";
import type { Broadcast } from "../broadcast.js";

const execAsync = promisify(exec);

const RunCommandParams = Type.Object({
  command: Type.String({
    description: "Shell command to run in the terminal. Viewers can see the output.",
  }),
});

type RunCommandParams = Static<typeof RunCommandParams>;

const COMMAND_TIMEOUT = 15_000; // 15 seconds
const MAX_OUTPUT = 4000; // characters
const CONTAINER_NAME = "vtuber-sandbox";

// Check if Docker sandbox is available (cached after first check)
let dockerAvailable: boolean | null = null;

async function isDockerAvailable(): Promise<boolean> {
  if (dockerAvailable !== null) return dockerAvailable;
  try {
    await execAsync(`docker inspect ${CONTAINER_NAME} --format '{{.State.Running}}'`, { timeout: 3000 });
    dockerAvailable = true;
    console.log("[TERMINAL] Docker sandbox detected — using sandboxed execution");
  } catch {
    dockerAvailable = false;
    console.log("[TERMINAL] No Docker sandbox — using local execution (unsafe)");
  }
  return dockerAvailable;
}

// Escape command for docker exec shell
function escapeForShell(cmd: string): string {
  // Use single quotes and escape any existing single quotes
  return cmd.replace(/'/g, "'\\''");
}

export function createTerminalTool(broadcast: Broadcast): AgentTool<typeof RunCommandParams> {
  // Check Docker availability on first use
  isDockerAvailable();

  return {
    name: "run_command",
    label: "Running command",
    description:
      "Execute a shell command in the terminal. Output is visible to stream viewers. Use for exploring files, running scripts, checking system info, etc.",
    parameters: RunCommandParams,
    execute: async (
      toolCallId,
      params,
      signal?,
      onUpdate?
    ): Promise<AgentToolResult<void>> => {
      console.log(`[TERMINAL] $ ${params.command}`);

      // Broadcast the command to terminal display
      broadcast.send({
        type: "terminal_output",
        data: `$ ${params.command}\n`,
      });

      try {
        let actualCommand: string;
        const useDocker = await isDockerAvailable();

        if (useDocker) {
          const escaped = escapeForShell(params.command);
          actualCommand = `docker exec ${CONTAINER_NAME} bash -c '${escaped}'`;
        } else {
          actualCommand = params.command;
        }

        const { stdout, stderr } = await execAsync(actualCommand, {
          timeout: COMMAND_TIMEOUT,
          cwd: useDocker ? undefined : (process.env.SANDBOX_CWD ?? "/tmp"),
          env: { ...process.env, TERM: "xterm-256color" },
        });

        const output = (stdout + stderr).slice(0, MAX_OUTPUT);

        broadcast.send({
          type: "terminal_output",
          data: output + "\n",
        });

        return {
          content: [{ type: "text", text: output || "(no output)" }],
          details: undefined,
        };
      } catch (err: any) {
        const errorMsg = (err.stdout ?? "") + (err.stderr ?? err.message ?? "Command failed");
        const truncated = errorMsg.slice(0, MAX_OUTPUT);

        broadcast.send({
          type: "terminal_output",
          data: truncated + "\n",
        });

        return {
          content: [{ type: "text", text: `Error: ${truncated}` }],
          details: undefined,
        };
      }
    },
  };
}
