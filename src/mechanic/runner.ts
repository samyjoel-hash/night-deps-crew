import { spawnSync } from "node:child_process";
import { appendFileSync, mkdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { runCommand } from "../command.ts";
import { APP } from "../git.ts";
import { redact, type Write } from "../log.ts";
import { type Settings, secretsOf, withoutSecrets } from "../settings.ts";
import type { InstallTarget } from "./install-rule.ts";
import { splitDiff, StreamReader } from "./stream.ts";

export type Ending = "done" | "quota" | "offline" | "timeout" | "failed";

export interface RepairResult {
  ending: Ending;
  message: string;
  /** When the plan's quota comes back, if Claude Code said so. */
  resetAt?: Date;
}

export interface RepairRequest {
  copy: string;
  task: string;
  attempt: number;
  prompt: string;
  install?: InstallTarget;
  /** Where Claude Code's own JSONL is kept, unchanged but for secrets. */
  recording: string;
  timeoutMs: number;
}

export function readEnding(run: { code: number | null; timedOut: boolean; completed: boolean; outOfQuota: boolean; message: string }): Ending {
  if (run.code === 0 && run.completed) return "done";
  if (run.outOfQuota || /usage limit|hit your .*limit|limit reached/i.test(run.message)) return "quota";
  if (run.timedOut || run.code === 143) return "timeout";
  if (/overloaded|rate.?limit|connection error|unable to connect|timed? ?out|API Error: (429|5\d\d)/i.test(run.message)) return "offline";
  return "failed";
}

const quote = (word: string) => `'${word.replaceAll("'", `'\\''`)}'`;

/** One unattended Claude Code run in a working copy. Whatever happens, it ends, and says how. */
export async function runMechanic(settings: Settings, request: RepairRequest, write: Write): Promise<RepairResult> {
  const { task, attempt, copy } = request;
  const { program, model } = settings.mechanic;
  const secrets = secretsOf(settings);
  mkdirSync(dirname(request.recording), { recursive: true });

  const hook = [process.execPath, join(import.meta.dirname, "command-hook.ts"), request.install?.name ?? "", request.install?.version ?? ""];
  const args = [
    ...["-p", request.prompt, "--output-format", "stream-json", "--verbose", "--model", model],
    // Only these tools, only files in the app, and none of this Mac's own settings or MCP servers.
    ...["--restricted", "--strict-mcp-config", "--tools", "Bash,Read,Edit,Write,Glob,Grep"],
    ...["--permission-mode", "acceptEdits", "--no-session-persistence"],
    ...["--settings", JSON.stringify({ hooks: { PreToolUse: [{ matcher: "Bash", hooks: [{ type: "command", command: hook.map(quote).join(" ") }] }] } })],
  ];

  // Commands can change files without a diff in the stream. Git has the real one for the manifest.
  const manifest = `${APP}/package.json`;
  const manifestDiff = () => spawnSync("/usr/bin/git", ["diff", "--no-color", "HEAD", "--", manifest], { cwd: copy, encoding: "utf8", timeout: 10_000 }).stdout ?? "";
  let lastManifest = manifestDiff();

  const reader = new StreamReader();
  write("mechanic", "mechanic.started", { attempt, model }, task);
  // It starts inside the app: commands and file tools then reach the app and nothing else of the repo.
  const run = await runCommand(program, args, {
    cwd: join(copy, APP),
    env: withoutSecrets(),
    timeoutMs: request.timeoutMs,
    pidFile: join(settings.root, ".night", "running.json"),
    onLine: (line) => {
      appendFileSync(request.recording, `${redact(line, secrets)}\n`);
      const events = reader.read(line);
      for (const event of events) write("mechanic", event.kind, event.data, task);
      if (!line.includes('"tool_result"')) return;
      const now = manifestDiff();
      if (now === lastManifest) return;
      lastManifest = now;
      if (events.some((event) => event.kind === "mechanic.edit" && event.data.file === manifest)) return;
      for (const edit of splitDiff(now)) write("mechanic", "mechanic.edit", { ...edit }, task);
    },
  });

  const message = reader.failure || (run.code === 0 ? "" : run.stderr.trim().slice(-500));
  const ending = readEnding({ code: run.code, timedOut: run.timedOut, completed: reader.completed, outOfQuota: reader.outOfQuota, message });
  const resetAt = ending === "quota" ? reader.quotaResetAt : undefined;
  write(
    "mechanic",
    "mechanic.finished",
    { attempt, ending, message, exitCode: run.code, ms: run.ms, planUsd: reader.planUsd, session: reader.sessionId, resetAt: resetAt?.toISOString() },
    task,
  );
  return { ending, message, ...(resetAt ? { resetAt } : {}) };
}
