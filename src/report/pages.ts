import { duration, type Words } from "./words.ts";
import type { Facts, TaskFact } from "./facts.ts";

interface Section {
  title: string;
  items: { text: string; url?: string }[];
  empty: string;
}

const usd = (amount: number) => `$${amount.toFixed(amount > 0 && amount < 0.1 ? 4 : 2)}`;

function doneLine(task: TaskFact): string {
  const parts = [task.update ? `${task.update.name} ${task.update.from} → ${task.update.to}` : task.title];
  if (task.update) parts.push(task.update.fixes.length > 0 ? `fixes ${task.update.fixes.join(", ")}` : "no known vulnerability fixed");
  parts.push(task.repaired.length > 0 ? `code repaired in ${task.repaired.map((file) => file.split("/").at(-1)).join(", ")}` : "no code change needed");
  return parts.join(" · ");
}

/** The report's content in its fixed order: what needs a person, what failed, what was done, then the figures. */
function sections(facts: Facts): Section[] {
  const withReason = (task: TaskFact) => ({ text: `${task.title}: ${task.reason}`, url: task.url });
  return [
    { title: "Needs a human", items: facts.needs.map((text) => ({ text })), empty: "Nothing. Put the kettle on." },
    {
      title: "What failed, and why",
      items: [...facts.failed, ...facts.later].map(withReason),
      empty: "Nothing failed.",
    },
    { title: "What was done", items: facts.merged.map((task) => ({ text: doneLine(task), url: task.url })), empty: "Nothing was merged." },
  ];
}

function figures(facts: Facts): [string, string][] {
  const gate = facts.mainGateFailed.length > 0 ? `${facts.mainGate} (${facts.mainGateFailed.join("; ")})` : facts.mainGate;
  return [
    ["Run time", `${duration(facts.runMs)}, of which ${duration(facts.idleMs)} idle with nothing to do`],
    ["Restarts", String(facts.restarts)],
    ["Agents' API cost", `${usd(facts.agentUsd)} of a ${usd(facts.spendCapUsd)} cap, ${facts.modelCalls} model calls`],
    ["The Mechanic's repairs", `${facts.mechanicRuns} runs on the Claude plan, worth about ${usd(facts.planUsd)} at API prices`],
    ["Quality gate on main", `${gate}. Coverage is not measured by SonarQube's Automatic Analysis.`],
  ];
}

const heading = (facts: Facts) => `Night guard's handover: ${facts.night}`;
const when = (facts: Facts) => `${facts.startedAt.slice(0, 16).replace("T", " ")} to ${facts.endedAt.slice(0, 16).replace("T", " ")} UTC`;

export function toMarkdown(facts: Facts, words: Words, audio: string | undefined): string {
  const list = (section: Section) =>
    section.items.length > 0 ? section.items.map((item) => `- ${item.text}${item.url ? ` ([pull request](${item.url}))` : ""}`).join("\n") : section.empty;
  return [
    `# ${heading(facts)}`,
    when(facts),
    words.opening,
    ...sections(facts).map((section) => `## ${section.title}\n\n${list(section)}`),
    `## The figures\n\n${figures(facts).map(([name, value]) => `- **${name}:** ${value}`).join("\n")}`,
    words.closing,
    audio ? `Voice note: [${audio}](${audio})` : "There is no voice note: it could not be recorded.",
  ].join("\n\n").concat("\n");
}

function escape(text: string): string {
  return text.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;").replaceAll('"', "&quot;");
}

export function toHtml(facts: Facts, words: Words, audio: string | undefined): string {
  const list = (section: Section) =>
    section.items.length > 0
      ? `<ul>${section.items.map((item) => `<li>${escape(item.text)}${item.url ? ` <a href="${escape(item.url)}">pull request</a>` : ""}</li>`).join("")}</ul>`
      : `<p class="none">${escape(section.empty)}</p>`;
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${escape(heading(facts))}</title>
<style>
:root { color-scheme: light dark; --ink: #1d2330; --paper: #faf8f3; --soft: #6b7180; --line: #ddd8cc; --lamp: #a65f00; }
@media (prefers-color-scheme: dark) { :root { --ink: #e9e6df; --paper: #14171f; --soft: #a0a5b3; --line: #313644; --lamp: #f0b35a; } }
body { margin: 0 auto; max-width: 46rem; padding: 2rem 1.25rem; background: var(--paper); color: var(--ink); font: 1rem/1.5 ui-serif, Georgia, serif; }
h1 { margin: 0; font-size: 1.6rem; }
h2 { margin: 1.5rem 0 .4rem; font-size: 1.1rem; color: var(--lamp); }
.when, .none, dt { color: var(--soft); }
ul { margin: 0; padding-left: 1.2rem; }
li { overflow-wrap: anywhere; margin-bottom: .3rem; }
a { color: inherit; }
dl { display: grid; grid-template-columns: max-content 1fr; gap: .3rem 1rem; margin: 0; padding-top: .8rem; border-top: 1px solid var(--line); }
dd { margin: 0; }
audio { width: 100%; margin-top: 1rem; }
@media (max-width: 34rem) { dl { grid-template-columns: 1fr; gap: 0; } dd { margin-bottom: .5rem; } }
</style>
</head>
<body>
<h1>${escape(heading(facts))}</h1>
<p class="when">${escape(when(facts))}</p>
<p>${escape(words.opening)}</p>
${sections(facts).map((section) => `<h2>${escape(section.title)}</h2>\n${list(section)}`).join("\n")}
<h2>The figures</h2>
<dl>${figures(facts).map(([name, value]) => `<dt>${escape(name)}</dt><dd>${escape(value)}</dd>`).join("")}</dl>
<p>${escape(words.closing)}</p>
${audio ? `<audio controls src="${escape(audio)}">Voice note: ${escape(audio)}</audio>` : '<p class="none">There is no voice note: it could not be recorded.</p>'}
</body>
</html>
`;
}
