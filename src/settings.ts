import { existsSync } from "node:fs";
import { join } from "node:path";

export type Mode = "night" | "test";

export interface Settings {
  mode: Mode;
  root: string;
  anthropicKey: string;
  githubToken: string;
  sonarToken: string;
  repo: string;
  sonarProject: string;
  model: string;
  tirion: { program: string; profile: string; model: string; timeoutMs: number };
  shiftMs: number;
  /** No new task starts this close to the end of the shift. */
  lastCallMs: number;
  maxTasks: number;
  spendCapUsd: number;
  /** Times Tirion may try to repair one task after its first change. */
  repairs: number;
  gateTimeoutMs: number;
  idleMs: number;
  /** The first pause after something outside fails. Each further pause is twice as long, up to 16 times this. */
  pauseMs: number;
  /** How often to ask SonarQube whether a result is there. */
  pollMs: number;
  urls: { github: string; sonar: string; osv: string; registry: string };
}

type Env = Record<string, string | undefined>;

const MINUTE = 60_000;

function positive(env: Env, name: string, fallback: number): number {
  const text = env[name]?.trim();
  if (!text) return fallback;
  const value = Number(text);
  if (!Number.isFinite(value) || value <= 0) throw new Error(`${name} must be a number above 0.`);
  return value;
}

function required(env: Env, names: readonly string[]): string[] {
  const missing = names.filter((name) => !env[name]?.trim());
  if (missing.length > 0) throw new Error(`Fill in ${missing.join(", ")} in .env first (see .env.example).`);
  return names.map((name) => env[name]?.trim() ?? "");
}

export function loadEnvFile(root: string): void {
  const file = join(root, ".env");
  if (existsSync(file)) process.loadEnvFile(file);
}

export function readSettings(mode: Mode, root: string, env: Env = process.env): Settings {
  const [anthropicKey = "", githubToken = "", sonarToken = ""] = required(env, ["ANTHROPIC_API_KEY", "GITHUB_TOKEN", "SONAR_TOKEN"]);
  const test = mode === "test";
  return {
    mode,
    root,
    anthropicKey,
    githubToken,
    sonarToken,
    repo: env.GITHUB_REPO?.trim() || "samyjoel-hash/night-deps-crew",
    sonarProject: env.SONAR_PROJECT_KEY?.trim() || "samyjoel-hash_night-deps-crew",
    model: "claude-sonnet-5-5",
    tirion: {
      program: env.TIRION_PROGRAM?.trim() || "tirion",
      profile: env.TIRION_PROFILE?.trim() || "claude-plan",
      model: "claude-sonnet-5-5",
      timeoutMs: positive(env, "TIRION_TIMEOUT_MINUTES", test ? 6 : 15) * MINUTE,
    },
    shiftMs: test ? positive(env, "TEST_MINUTES", 15) * MINUTE : positive(env, "NIGHT_HOURS", 7) * 60 * MINUTE,
    lastCallMs: (test ? 4 : 20) * MINUTE,
    maxTasks: test ? positive(env, "TEST_TASKS", 3) : Number.POSITIVE_INFINITY,
    spendCapUsd: test ? positive(env, "TEST_SPEND_CAP_USD", 0.5) : positive(env, "NIGHT_SPEND_CAP_USD", 2),
    repairs: test ? 1 : 2,
    gateTimeoutMs: (test ? 5 : 15) * MINUTE,
    idleMs: (test ? 1 : 15) * MINUTE,
    pauseMs: MINUTE,
    pollMs: 15_000,
    urls: {
      github: "https://api.github.com",
      sonar: "https://sonarcloud.io",
      osv: "https://api.osv.dev",
      registry: "https://registry.npmjs.org",
    },
  };
}

export function secretsOf(settings: Settings): string[] {
  return [settings.anthropicKey, settings.githubToken, settings.sonarToken];
}

/** The environment for tools that must never see the crew's secrets: Tirion, npm and the demo app's tests. */
export function withoutSecrets(env: Env = process.env): NodeJS.ProcessEnv {
  const { ANTHROPIC_API_KEY: _a, GITHUB_TOKEN: _g, SONAR_TOKEN: _s, ...rest } = env;
  return { ...rest, npm_config_ignore_scripts: "true", npm_config_save_exact: "true" };
}
