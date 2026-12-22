import { spawnSync } from "node:child_process";
import { appendFileSync, mkdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { runCommand } from "../command.ts";
import { redact, type Write } from "../log.ts";
import { type Settings, secretsOf, withoutSecrets } from "../settings.ts";
import type { InstallTarget } from "./install-rule.ts";
import { splitDiff, StreamReader } from "./stream.ts";

export type Ending = "done" | "quota" | "offline" | "refused" | "timeout" | "failed";

export interface RepairResult {
  ending: Ending;
  message: string;
  /** When the plan's quota comes back, if Tirion said so. */
  resetAt?: Date;
}

export interface RepairRequest {
  copy: string;
  task: string;
  attempt: number;
  prompt: string;
  install?: InstallTarget;
  /** Where Tirion's own JSONL is kept, unchanged but for secrets. */
  recording: string;
  timeoutMs: number;
}

const UNIT_MS: Record<string, number> = { d: 86_400_000, h: 3_600_000, m: 60_000, s: 1_000 };

/** Reads "resets in 2h 13m" and the like. */
export function readReset(message: string, now: Date): Date | undefined {
  const start = /resets? in /i.exec(message);
  if (!start) return undefined;
  // The wait runs up to the local time in brackets, or to the end of the sentence.
  const wait = message.slice(start.index + start[0].length).split(/[(;.·]/)[0] ?? "";
  // Read word by word, as in "2h 13m" or "45 minutes": a number, then a unit in the same word or the next one.
  let ms = 0;
  let amount: number | undefined;
  for (const word of wait.split(/[\s,]+/)) {
    let digits = 0;
    while (digits < word.length && word.charAt(digits) >= "0" && word.charAt(digits) <= "9") digits += 1;
    if (digits > 0) amount = Number(word.slice(0, digits));
    const unit = word.charAt(digits).toLowerCase();
    if (amount !== undefined && Object.hasOwn(UNIT_MS, unit)) {
      ms += amount * (UNIT_MS[unit] ?? 0);
      amount = undefined;
    }
  }
  return ms > 0 ? new Date(now.getTime() + ms) : undefined;
}

export function readEnding(run: { code: number | null; timedOut: boolean; completed: boolean; message: string }): Ending {
  if (/quota|usage limit|plan's limit|limit is reached/i.test(run.message)) return "quota";
  if (run.timedOut || run.code === 143) return "timeout";
  if (run.code === 75 || /service (at capacity|didn't take)|overloaded|rate.?limit|connection lost/i.test(run.message)) return "offline";
  if (/requested permission/i.test(run.message)) return "refused";
  return run.code === 0 && run.completed ? "done" : "failed";
}

/** One unattended Tirion run in a working copy. Whatever happens, it ends, and says how. */
export async function runTirion(settings: Settings, request: RepairRequest, write: Write): Promise<RepairResult> {
  const { task, attempt, copy } = request;
  const { program, profile, model } = settings.tirion;
  const seconds = Math.max(60, Math.floor(request.timeoutMs / 1_000));
  const secrets = secretsOf(settings);
  mkdirSync(dirname(request.recording), { recursive: true });

  const hook = {
    id: "night-install",
    command: process.execPath,
    args: [join(import.meta.dirname, "install-hook.ts"), request.install?.name ?? "", request.install?.version ?? ""],
    onFailure: "block",
  };
  const args = [
    ...["--prompt", request.prompt, "--format", "jsonl", "--quiet", "--timeout", String(seconds)],
    ...["--build-provider-profile", profile, "--build-base-model", model],
    ...["--access", "workspace", "--prompt-permission-mode", "fail-on-ask"],
    ...["--hooks-config", JSON.stringify({ hooks: { PermissionRequest: [{ matcher: "*", hooks: [hook] }] } })],
    ...(request.install ? ["--allow-network=registry.npmjs.org"] : []),
    ...["--no-subagents", "--no-memory-auto-save"],
  ];

  // Commands can change files without a diff in the stream. Git has the real one for the manifest.
  const manifest = "demo-app/package.json";
  const manifestDiff = () => spawnSync("/usr/bin/git", ["diff", "--no-color", "HEAD", "--", manifest], { cwd: copy, encoding: "utf8", timeout: 10_000 }).stdout ?? "";
  let lastManifest = manifestDiff();

  const reader = new StreamReader();
  write("tirion", "tirion.started", { attempt, model }, task);
  const run = await runCommand(program, args, {
    cwd: copy,
    env: withoutSecrets(),
    timeoutMs: (seconds + 60) * 1_000,
    pidFile: join(settings.root, ".night", "running.json"),
    onLine: (line) => {
      appendFileSync(request.recording, `${redact(line, secrets)}\n`);
      const events = reader.read(line);
      for (const event of events) write("tirion", event.kind, event.data, task);
      if (!line.includes('"tool_call_completed"')) return;
      const now = manifestDiff();
      if (now === lastManifest) return;
      lastManifest = now;
      if (events.some((event) => event.kind === "tirion.edit" && event.data.file === manifest)) return;
      for (const edit of splitDiff(now)) write("tirion", "tirion.edit", { ...edit }, task);
    },
  });

  const message = reader.failure || (run.code === 0 ? "" : run.stderr.trim().slice(-500));
  const ending = readEnding({ code: run.code, timedOut: run.timedOut, completed: reader.completed, message });
  const resetAt = ending === "quota" ? readReset(message, new Date()) : undefined;
  write(
    "tirion",
    "tirion.finished",
    { attempt, ending, message, exitCode: run.code, ms: run.ms, planUsd: reader.planUsd, session: reader.sessionId, resetAt: resetAt?.toISOString() },
    task,
  );
  return { ending, message, ...(resetAt ? { resetAt } : {}) };
}
