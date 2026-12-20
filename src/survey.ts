import { readFileSync } from "node:fs";
import { join } from "node:path";
import { runCommand } from "./command.ts";
import { requestJson, RetryLater } from "./http.ts";
import { withoutSecrets } from "./settings.ts";
import { nextStep, type UpdateTask, updateTaskId, type Vulnerability } from "./tasks.ts";

export interface SurveyUrls {
  osv: string;
  registry: string;
}

interface OsvAnswer {
  vulns?: { id: string; summary?: string }[];
  next_page_token?: string;
}

const known = new Map<string, Vulnerability[]>();

export async function vulnerabilitiesOf(osv: string, name: string, version: string): Promise<Vulnerability[]> {
  const key = `${osv} ${name}@${version}`;
  const cached = known.get(key);
  if (cached) return cached;
  const found: Vulnerability[] = [];
  let page: string | undefined;
  do {
    const answer: OsvAnswer = await requestJson<OsvAnswer>(`${osv}/v1/query`, {
      method: "POST",
      body: { package: { name, ecosystem: "npm" }, version, ...(page ? { page_token: page } : {}) },
    });
    for (const { id, summary } of answer.vulns ?? []) found.push({ id, summary: summary ?? "" });
    page = answer.next_page_token;
  } while (page);
  known.set(key, found);
  return found;
}

/** Names npm reports as outdated. npm exits 1 when it finds some, so the JSON decides, not the exit code. */
async function outdatedNames(appDir: string): Promise<string[]> {
  const result = await runCommand("npm", ["outdated", "--json"], { cwd: appDir, timeoutMs: 120_000, env: withoutSecrets() });
  let answer: unknown;
  try {
    answer = JSON.parse(result.stdout || "{}");
  } catch {
    answer = undefined;
  }
  if (typeof answer !== "object" || answer === null || "error" in answer || result.timedOut || result.code === null) {
    throw new RetryLater(`npm outdated failed: ${(result.stderr || result.stdout).trim().slice(0, 300) || "no answer"}`);
  }
  return Object.keys(answer);
}

/** The next safe update for every outdated runtime dependency, with the vulnerabilities each one fixes. */
export async function findUpdates(appDir: string, urls: SurveyUrls): Promise<{ updates: UpdateTask[]; outdated: number; vulnerable: number }> {
  const manifest = JSON.parse(readFileSync(join(appDir, "package.json"), "utf8")) as { dependencies?: Record<string, string> };
  const pinned = manifest.dependencies ?? {};
  const outdated = (await outdatedNames(appDir)).filter((name) => name in pinned);
  const updates: UpdateTask[] = [];
  let vulnerable = 0;
  for (const name of Object.keys(pinned)) {
    const from = pinned[name] ?? "";
    const open = await vulnerabilitiesOf(urls.osv, name, from);
    if (open.length > 0) vulnerable += 1;
    if (!outdated.includes(name)) continue;
    const info = await requestJson<{ versions: Record<string, unknown>; "dist-tags": { latest: string } }>(
      `${urls.registry}/${name.replace("/", "%2f")}`,
      { headers: { accept: "application/vnd.npm.install-v1+json" } },
    );
    const next = nextStep(from, Object.keys(info.versions), info["dist-tags"].latest);
    if (!next) continue;
    const left = new Set((await vulnerabilitiesOf(urls.osv, name, next.to)).map((vulnerability) => vulnerability.id));
    const fixes = open.filter((vulnerability) => !left.has(vulnerability.id));
    updates.push({ type: "update", id: updateTaskId(name, next.to), name, from, ...next, fixes });
  }
  return { updates, outdated: outdated.length, vulnerable };
}
