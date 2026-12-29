import type { Data, LogEvent, Who } from "../log.ts";

export type Actor = Exclude<Who, "crew">;

const ESC = "\u001b[";
const paint = (code: string) => (text: string) => `${ESC}${code}m${text}${ESC}0m`;
export const red = paint("31");
export const green = paint("32");
const dim = paint("2");
const bold = paint("1");

export const ACTORS: Record<Actor, { name: string; job: string; banner: (text: string) => string }> = {
  scout: { name: "SCOUT", job: "finds the work", banner: paint("1;30;46") },
  keeper: { name: "KEEPER", job: "checks and merges", banner: paint("1;30;43") },
  mechanic: { name: "MECHANIC", job: "repairs the code", banner: paint("1;37;45") },
};

/** Text from a log can hold anything. Control characters are dropped, so it can never steer the terminal. */
export function clean(text: string): string {
  return text.replaceAll(/[\u0000-\u0008\u000b-\u001f\u007f-\u009f]/g, "").replaceAll("\t", "  ");
}

const text = (data: Data, key: string) => clean(typeof data[key] === "string" || typeof data[key] === "number" ? String(data[key]) : "");
const list = (data: Data, key: string) => {
  const value = data[key];
  return Array.isArray(value) ? value.map((item) => clean(String(item))) : [];
};

export function diffLines(diff: string): string[] {
  return diff
    .split("\n")
    .filter((line) => line !== "" && !/^(---|\+\+\+|diff |index |\\)/.test(line))
    .map((raw) => {
      const line = clean(raw);
      if (line.startsWith("+")) return green(line);
      if (line.startsWith("-")) return red(line);
      return dim(line);
    });
}

/** Turns one actor's log events into lines for its window. It remembers failing tests, to show them turn green. */
export class Renderer {
  readonly actor: Actor;
  task = "";
  #red = new Set<string>();

  constructor(actor: Actor) {
    this.actor = actor;
  }

  render(event: LogEvent): string[] {
    if (event.who !== this.actor) return [];
    if (event.task && event.task !== this.task) this.#red.clear();
    this.task = event.kind === "task.finished" ? "" : (event.task ?? this.task);
    const [first, ...rest] = this.#lines(event);
    if (first === undefined) return [];
    const time = dim(new Date(event.at).toLocaleTimeString("en-GB"));
    return [`${time} ${first}`, ...rest.map((line) => `         ${line}`)];
  }

  #tests(data: Data): string[] {
    const tests = (Array.isArray(data.tests) ? data.tests : []) as unknown as { name: string; ok: boolean }[];
    const failing = tests.filter((line) => !line.ok).map((line) => clean(line.name));
    const passing = new Set(tests.filter((line) => line.ok).map((line) => clean(line.name)));
    // A test file that could not even load is red under its own name, and is simply gone once it loads again.
    const turned = [...this.#red].filter((name) => passing.has(name) || (failing.length === 0 && passing.size > 0));
    this.#red = new Set([...[...this.#red].filter((name) => !turned.includes(name)), ...failing]);
    const total = `${passing.size} pass, ${failing.length} fail`;
    return [bold(failing.length > 0 ? red(`Tests: ${total}`) : green(`Tests: ${total}`)), ...failing.map((name) => red(`✖ ${name}`)), ...turned.map((name) => green(`✔ ${name} (was red)`))];
  }

  #lines({ kind, data, task }: LogEvent): string[] {
    switch (kind) {
      case "waiting":
        return [dim(`Waiting until ${new Date(text(data, "until")).toLocaleTimeString("en-GB")}: ${text(data, "reason")}`)];
      case "survey.started":
        return ["Looking at npm, OSV and SonarQube..."];
      case "survey.finished":
        return [
          bold(`${text(data, "outdated")} outdated, ${text(data, "vulnerable")} vulnerable, ${text(data, "issues")} SonarQube issues. Gate on main: ${text(data, "gate")}`),
          ...list(data, "open").map((title) => `· ${title}`),
        ];
      case "survey.failed":
        return [red(`The survey failed: ${text(data, "message")}`)];
      case "task.picked":
        return [bold(`Picked: ${text(data, "title")}`), dim(`${text(data, "by") === "model" ? "Scout's reason" : "By rule"}: ${text(data, "reason")}`)];
      case "nothing.to.do":
        return ["Nothing to do right now."];
      case "facts.gathered":
        return [`Gathered the facts for the report: ${text(data, "merged")} merged, ${text(data, "failed")} failed, ${text(data, "later")} for later.`];
      case "gate.main":
        return [`Final quality gate on main: ${text(data, "status") === "OK" ? green("OK") : red(text(data, "status"))}`];
      case "branch.started":
        return [bold(`New task: ${clean(task ?? "")}`), dim(`branch ${text(data, "branch")}`)];
      case "check.finished":
        return [`My own check, ${list(data, "files").length} files changed.`, ...this.#tests(data)];
      case "change.rejected":
        return [red(`Sent back to the mechanic: ${text(data, "reason").split("\n")[0]}`)];
      case "pull.opened":
        return [`Pull request #${text(data, "number")} ${data.reused ? "found again" : "opened"}: ${text(data, "url")}`];
      case "gate.waiting":
        return [dim(`Waiting for SonarQube on commit ${text(data, "sha").slice(0, 7)}...`)];
      case "gate.read":
        return [`Quality gate: ${text(data, "status") === "OK" ? green("OK") : red(text(data, "status"))}`, ...list(data, "failed").map(red)];
      case "task.merged":
        return [green(`Merged #${text(data, "number")}${data.already ? " (it was already merged before the restart)" : ""}`)];
      case "pull.closed":
        return [red(`Closed #${text(data, "number")} without merging: ${text(data, "reason")}`)];
      case "task.finished":
        return [bold(`${text(data, "title")}: ${text(data, "result") === "merged" ? green("merged") : red(text(data, "result"))}`)];
      case "voice.recorded":
        return [`Voice note recorded, ${Number(data.seconds).toFixed(1)} seconds.`];
      case "report.written":
        return [bold("The morning report is written.")];
      case "mechanic.started":
        return [bold(`Run ${text(data, "attempt")} with ${text(data, "model")}`)];
      case "mechanic.says":
        return text(data, "text").split("\n");
      case "mechanic.runs":
        return [dim(`$ ${text(data, "what").split("\n")[0]?.slice(0, 160)}`)];
      case "mechanic.edit":
        return [bold(text(data, "file")), ...diffLines(typeof data.diff === "string" ? data.diff : "")];
      case "mechanic.tests":
        return this.#tests(data);
      case "mechanic.refused":
        return [red(`Not allowed: ${text(data, "reason")}`)];
      case "mechanic.waits":
        return [dim(`The model is busy: ${text(data, "reason")}`)];
      case "mechanic.finished":
        return [text(data, "ending") === "done" ? green("Finished.") : red(`Ended: ${text(data, "ending")} ${text(data, "message")}`)];
      default:
        return [dim(kind)];
    }
  }
}
