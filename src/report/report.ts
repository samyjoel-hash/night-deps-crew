import { rmSync } from "node:fs";
import { join } from "node:path";
import { OmegaRuntime, ProviderRegistry, ToolRegistry } from "@future-agi/omega-core";
import { agent } from "@future-agi/omega-sdk";
import { runCommand } from "../command.ts";
import type { Crew } from "../crew-context.ts";
import { writeJson, writeWhole } from "../files.ts";
import { jsonObjectIn } from "../json-text.ts";
import { withoutSecrets } from "../settings.ts";
import { type Facts, gatherFacts } from "./facts.ts";
import { toHtml, toMarkdown } from "./pages.ts";
import { askForWords, fill, plainWords, type Words, wordsProblem } from "./words.ts";

const AUDIO = "handover.m4a";
const TARGET_SECONDS = 20;

const writer = (model: string) =>
  agent({
    id: "keeper",
    name: "Keeper",
    instructions: `You are Keeper, a night guard who looks after a codebase. Write the words of your handover note: short, dry, a little funny, and always honest. Never make a night sound better than it was.
Answer with JSON only: {"opening": "...", "closing": "...", "voice": "..."}
- opening: one or two sentences. closing: one sentence.
- voice: about fifty words to be read aloud, starting with good morning. Say first what needs a person, then what failed, then what was done.
- Never write a number, as digits or as a word. Where you need one, write a placeholder and code will fill it in: {merged}, {failed}, {later}, {needs}, {fixes} (vulnerabilities fixed), {restarts}, {runtime}. Word the sentence so it also reads well when the number is one.
- voice must contain {merged}. If something failed it must contain {failed}. If something needs a person it must contain {needs}.`,
    model,
    tools: [],
  }).spec;

function parseWords(content: unknown): Words | undefined {
  const json = typeof content === "string" ? jsonObjectIn(content) : undefined;
  if (!json) return undefined;
  try {
    return JSON.parse(json) as Words;
  } catch {
    return undefined;
  }
}

/** Asks the model for the words, twice at most. Words that fail the check are never used. */
async function findWords(crew: Crew, facts: Facts): Promise<{ words: Words; by: "model" | "rule" }> {
  const runtime = new OmegaRuntime({ tools: new ToolRegistry(), providers: new ProviderRegistry().register(crew.model) });
  let hint = "";
  for (let attempt = 1; attempt <= 2; attempt += 1) {
    try {
      const { content } = await runtime.run(writer(crew.model.id), { input: `${askForWords(facts)}${hint}` });
      const words = parseWords(content);
      const problem = words ? wordsProblem(words, facts) : "the answer was not the JSON asked for";
      if (words && !problem) return { words: fill(words, facts), by: "model" };
      crew.write("keeper", "report.words.rejected", { attempt, reason: problem });
      hint = `\n\nYour last answer could not be used: ${problem}.`;
    } catch (error) {
      crew.write("keeper", "report.words.rejected", { attempt, reason: error instanceof Error ? error.message : String(error) });
    }
  }
  return { words: fill(plainWords(facts), facts), by: "rule" };
}

async function record(crew: Crew, text: string, rate: number): Promise<number | undefined> {
  const file = join(crew.dir, AUDIO);
  const options = { cwd: crew.dir, timeoutMs: 120_000, env: withoutSecrets() };
  const spoken = await runCommand("say", ["-r", String(rate), "-o", file, "--data-format=aac", "--", text], options);
  if (spoken.code !== 0) return undefined;
  const info = await runCommand("afinfo", [file], options);
  const seconds = Number(/estimated duration: ([\d.]+) sec/.exec(info.stdout)?.[1]);
  return seconds > 0 ? seconds : undefined;
}

/** Records the voice note, measures it, and reads it again at another speed if it is far from twenty seconds. */
async function recordVoice(crew: Crew, text: string): Promise<string | undefined> {
  const rate = 175;
  let seconds = await record(crew, text, rate);
  if (seconds !== undefined && Math.abs(seconds - TARGET_SECONDS) > 3) {
    seconds = await record(crew, text, Math.round(Math.min(230, Math.max(140, (rate * seconds) / TARGET_SECONDS))));
  }
  if (seconds === undefined) {
    rmSync(join(crew.dir, AUDIO), { force: true });
    crew.write("keeper", "voice.failed");
    return undefined;
  }
  crew.write("keeper", "voice.recorded", { file: AUDIO, seconds });
  return AUDIO;
}

/** The morning report, with nobody's help: Scout gathers the facts from the log, Keeper finds the words and the voice. */
export async function writeReport(crew: Crew): Promise<void> {
  const facts = gatherFacts(crew.events());
  writeJson(join(crew.dir, "facts.json"), facts);
  crew.write("scout", "facts.gathered", { merged: facts.merged.length, failed: facts.failed.length, later: facts.later.length, needs: facts.needs.length });
  const { words, by } = await findWords(crew, facts);
  // The writing itself costs a little, so the cost is read again once it is done.
  const { agentUsd, modelCalls } = gatherFacts(crew.events());
  const final = { ...facts, agentUsd, modelCalls };
  const audio = await recordVoice(crew, words.voice);
  writeWhole(join(crew.dir, "handover.md"), toMarkdown(final, words, audio));
  writeWhole(join(crew.dir, "handover.html"), toHtml(final, words, audio));
  crew.write("keeper", "report.written", { words: by, html: "handover.html", markdown: "handover.md", audio });
}
