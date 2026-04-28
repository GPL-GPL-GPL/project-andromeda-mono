import { mkdir, appendFile } from "node:fs/promises";
import path from "node:path";

import type { SDKMessage } from "@anthropic-ai/claude-agent-sdk";

const ANSI_PALETTE: readonly string[] = [
  "\x1b[36m",
  "\x1b[35m",
  "\x1b[33m",
  "\x1b[32m",
  "\x1b[34m",
  "\x1b[31m",
  "\x1b[96m",
  "\x1b[95m"
];
const ANSI_RESET = "\x1b[0m";

export interface LaneLogger {
  readonly laneId: string;
  init(): Promise<void>;
  onLifecycle(event: string, detail?: unknown): Promise<void>;
  onSdkMessage(msg: SDKMessage): Promise<void>;
}

export interface LaneLoggerOptions {
  readonly laneId: string;
  readonly worktreePath: string;
  readonly quiet: boolean;
}

export function createLaneLogger(options: LaneLoggerOptions): LaneLogger {
  const dir = path.join(options.worktreePath, ".deployer");
  const jsonlPath = path.join(dir, "agent.log");
  const textPath = path.join(dir, "agent.txt");
  const color = ANSI_PALETTE[hashId(options.laneId) % ANSI_PALETTE.length] ?? "";

  let initialized = false;

  const init = async (): Promise<void> => {
    if (initialized) return;
    await mkdir(dir, { recursive: true });
    initialized = true;
  };

  const writeStdout = (line: string): void => {
    if (options.quiet) return;
    process.stdout.write(`${color}[${options.laneId}]${ANSI_RESET} ${line}\n`);
  };

  return {
    laneId: options.laneId,
    init,
    async onLifecycle(event, detail) {
      await init();
      const record = JSON.stringify({
        ts: new Date().toISOString(),
        kind: "lifecycle",
        event,
        detail: detail ?? null
      });
      await appendFile(jsonlPath, record + "\n", "utf8");
      writeStdout(
        `<<${event}>>${detail ? " " + truncate(stringify(detail), 200) : ""}`
      );
    },
    async onSdkMessage(msg) {
      await init();
      await appendFile(jsonlPath, JSON.stringify(msg) + "\n", "utf8");
      const text = extractAssistantText(msg);
      if (text) {
        await appendFile(textPath, text + "\n\n", "utf8");
        for (const line of text.split(/\r?\n/u)) {
          if (line.trim() === "") continue;
          writeStdout(line);
        }
      } else if (msg.type === "result") {
        writeStdout(
          `<<result>> subtype=${msg.subtype} turns=${msg.num_turns} cost=$${msg.total_cost_usd.toFixed(4)}`
        );
      }
    }
  };
}

function extractAssistantText(msg: SDKMessage): string | null {
  if (msg.type !== "assistant") return null;
  const content = (msg.message as { content?: unknown }).content;
  if (!Array.isArray(content)) return null;
  const parts: string[] = [];
  for (const block of content) {
    if (
      block &&
      typeof block === "object" &&
      (block as { type?: unknown }).type === "text" &&
      typeof (block as { text?: unknown }).text === "string"
    ) {
      parts.push((block as { text: string }).text);
    }
  }
  return parts.length ? parts.join("\n") : null;
}

function hashId(id: string): number {
  let h = 0;
  for (let i = 0; i < id.length; i += 1) {
    h = (h * 31 + id.charCodeAt(i)) | 0;
  }
  return Math.abs(h);
}

function truncate(s: string, max: number): string {
  return s.length <= max ? s : s.slice(0, max - 1) + "...";
}

function stringify(value: unknown): string {
  try {
    return typeof value === "string" ? value : JSON.stringify(value);
  } catch {
    return String(value);
  }
}
