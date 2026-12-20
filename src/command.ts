import { spawn, spawnSync } from "node:child_process";
import { rmSync } from "node:fs";
import { createInterface } from "node:readline";
import { readJson, writeJson } from "./files.ts";

const KEEP_CHARS = 200_000;
const KILL_GRACE_MS = 5_000;

export interface CommandOptions {
  cwd: string;
  timeoutMs: number;
  env?: NodeJS.ProcessEnv;
  /** Gets each line of standard output as it arrives. */
  onLine?: (line: string) => void;
  /** Where to note the running process, so a restarted crew can stop it if this crew dies. */
  pidFile?: string;
}

export interface CommandResult {
  code: number | null;
  stdout: string;
  stderr: string;
  timedOut: boolean;
  ms: number;
}

/** A process and when it started, since a pid alone can be used again by a stranger. */
export interface ProcessId {
  pid: number;
  started: string;
}

function startTime(pid: number): string {
  return spawnSync("/bin/ps", ["-o", "lstart=", "-p", String(pid)], { encoding: "utf8" }).stdout?.trim() ?? "";
}

export function identify(pid: number): ProcessId {
  return { pid, started: startTime(pid) };
}

export function isRunning({ pid, started }: ProcessId): boolean {
  try {
    process.kill(pid, 0);
  } catch {
    return false;
  }
  return started === "" || startTime(pid) === started;
}

function killGroup(pid: number, signal: NodeJS.Signals): void {
  try {
    process.kill(-pid, signal);
  } catch (error) {
    if (!(error instanceof Error && "code" in error && (error.code === "ESRCH" || error.code === "EPERM"))) throw error;
  }
}

/**
 * Runs one command in its own process group and always comes back: at the time limit the whole group is stopped,
 * so nothing it started can hang the night.
 */
export async function runCommand(program: string, args: readonly string[], options: CommandOptions): Promise<CommandResult> {
  const began = Date.now();
  const child = spawn(program, args, {
    cwd: options.cwd,
    env: options.env ?? process.env,
    detached: true,
    stdio: ["ignore", "pipe", "pipe"],
  });
  const { pid } = child;
  if (pid !== undefined && options.pidFile) writeJson(options.pidFile, identify(pid));

  let stdout = "";
  let stderr = "";
  let timedOut = false;
  child.stdout.setEncoding("utf8").on("data", (chunk: string) => {
    stdout = (stdout + chunk).slice(-KEEP_CHARS);
  });
  child.stderr.setEncoding("utf8").on("data", (chunk: string) => {
    stderr = (stderr + chunk).slice(-KEEP_CHARS);
  });
  if (options.onLine) createInterface({ input: child.stdout }).on("line", options.onLine);

  const timers: NodeJS.Timeout[] = [];
  const code = await new Promise<number | null>((resolve) => {
    const stop = () => {
      timedOut = true;
      if (pid === undefined) return resolve(null);
      killGroup(pid, "SIGTERM");
      timers.push(
        setTimeout(() => {
          killGroup(pid, "SIGKILL");
          // A stray grandchild can hold the pipes open, so do not wait for them any longer.
          timers.push(setTimeout(() => resolve(null), 1_000));
        }, KILL_GRACE_MS),
      );
    };
    timers.push(setTimeout(stop, options.timeoutMs));
    child.once("error", (error) => {
      stderr += error.message;
      resolve(null);
    });
    child.once("close", (exitCode) => resolve(exitCode));
  });
  for (const timer of timers) clearTimeout(timer);
  child.stdout.destroy();
  child.stderr.destroy();
  if (options.pidFile) rmSync(options.pidFile, { force: true });
  return { code, stdout, stderr, timedOut, ms: Date.now() - began };
}

/** Stops a command left running by a crew that died. The start time guards against a pid that was used again. */
export function stopLeftover(pidFile: string): boolean {
  const left = readJson<ProcessId>(pidFile);
  if (!left) return false;
  const running = left.started !== "" && isRunning(left);
  if (running) killGroup(left.pid, "SIGKILL");
  rmSync(pidFile, { force: true });
  return running;
}
