import { join } from "node:path";
import {
  AgentWorkflowRunner,
  agentStep,
  defineWorkflow,
  inputStep,
  type JsonObject,
  type JsonValue,
  OmegaRuntime,
  outputStep,
  ProviderRegistry,
  tool,
  ToolRegistry,
  toolStep,
} from "@future-agi/omega-core";
import { type Crew, OutOfTime } from "./crew-context.ts";
import { readJson, writeJson } from "./files.ts";
import type { Keeper, Work } from "./keeper.ts";
import { choose, describeChoices, scoutAgent } from "./scout.ts";
import { type Task, titleOf } from "./tasks.ts";

type Runner = AgentWorkflowRunner;
type Checkpoint = Parameters<Runner["resume"]>[2]["checkpoint"];

interface SavedStep {
  round: number;
  checkpoint: Checkpoint;
}

export interface RoundResult {
  task: Task;
  work: Work;
}

const fileOf = (crew: Crew) => join(crew.dir, "checkpoint.json");

/** The step a crashed round would go on with. */
export function savedStep(crew: Crew, round: number): string | undefined {
  const saved = readJson<SavedStep>(fileOf(crew));
  return saved?.round === round ? saved.checkpoint.nextNodeIds.join(", ") : undefined;
}

function buildRound(crew: Crew, keeper: Keeper, round: number) {
  const tools = new ToolRegistry();
  const step = (name: string, description: string, run: (input: JsonObject) => Promise<unknown>) => {
    tools.register(
      tool({
        name,
        description,
        inputSchema: { type: "object", additionalProperties: true },
        execute: async (input: JsonObject) => (await run(input)) as JsonValue,
      }),
    );
    return name;
  };
  /** A step of Keeper's. When time runs out, the task is put off instead of failing. */
  const keeperStep = (name: string, description: string, run: (task: Task, work: Work) => Promise<Work>) =>
    step(name, description, async (input) => {
      const task = (input.chosen as unknown as { task: Task }).task;
      const work = input.work as unknown as Work;
      try {
        return await run(task, work);
      } catch (error) {
        if (!(error instanceof OutOfTime)) throw error;
        const start: Work = { verdict: "later", reason: "", branch: keeper.branchOf(task), base: "", sha: "", pull: 0, url: "" };
        return { ...start, ...work, verdict: "later", reason: error.message };
      }
    });

  step("choose", "Settles on the one task of this round.", async ({ tasks, answer }) => {
    const chosen = choose(tasks as unknown as Task[], answer);
    crew.write("scout", "task.picked", { title: titleOf(chosen.task), by: chosen.by, reason: chosen.reason, task: JSON.parse(JSON.stringify(chosen.task)) }, chosen.task.id);
    return chosen;
  });
  keeperStep("change", "Has the mechanic make the change until the checks pass.", (task) => keeper.change(task));
  keeperStep("propose", "Opens the pull request.", (task, work) => keeper.propose(task, work));
  keeperStep("judge", "Waits for the quality gate.", (task, work) => keeper.judge(task, work));
  keeperStep("settle", "Merges or closes the pull request.", (task, work) => keeper.settle(task, work));

  const scout = scoutAgent(crew.model.id);
  const chosen = "{{nodes.choose.content}}";
  const { workflow } = defineWorkflow({
    id: "one-task",
    name: "One task of the night",
    steps: [
      inputStep(),
      agentStep("pick", scout, {
        input: "{{input.choices}}",
        // The spend meter has logged why. The night goes on with the safest task.
        onError: () => ({ goto: "choose", update: {} }),
      }),
      toolStep("choose", "choose", { arguments: { tasks: "{{input.tasks}}", answer: "{{nodes.pick.content}}" } }),
      toolStep("change", "change", { arguments: { chosen } }),
      toolStep("propose", "propose", { arguments: { chosen, work: "{{nodes.change.content}}" } }),
      toolStep("judge", "judge", { arguments: { chosen, work: "{{nodes.propose.content}}" } }),
      toolStep("settle", "settle", { arguments: { chosen, work: "{{nodes.judge.content}}" } }),
      outputStep("result", { inputFrom: "nodes.settle.content" }),
    ],
  });

  const runtime = new OmegaRuntime({ tools, providers: new ProviderRegistry().register(crew.model) });
  const runner = new AgentWorkflowRunner({
    runtime,
    agents: [scout],
    // Every Keeper step looks at what is already done before it acts, so re-running the interrupted one is safe and wanted.
    journal: false,
    onEvent: (event) => {
      // The runner waits for this, so a finished step is on disk before the next one starts.
      if (event.kind !== "workflow.checkpointed" || event.checkpoint?.phase !== "after_superstep") return;
      writeJson(fileOf(crew), { round, checkpoint: event.checkpoint } satisfies SavedStep);
      crew.write("crew", "step.saved", { round, next: [...event.checkpoint.nextNodeIds] });
    },
  });
  return { runner, workflow };
}

/** Takes one task from choice to merge or close, going on from the last saved step if there is one. */
export async function runRound(crew: Crew, keeper: Keeper, round: number, tasks: readonly Task[]): Promise<RoundResult> {
  const { runner, workflow } = buildRound(crew, keeper, round);
  const saved = readJson<SavedStep>(fileOf(crew));
  const input = { tasks: JSON.parse(JSON.stringify(tasks)) as JsonValue, choices: describeChoices(tasks) };
  const output =
    saved?.round === round
      ? await runner.resume(workflow, { input }, { checkpoint: saved.checkpoint })
      : await runner.run(workflow, { input });
  if (output.status !== "succeeded") {
    const failed = output.steps.find((entry) => entry.status === "failed");
    throw new Error(failed ? `${failed.nodeId}: ${failed.error ?? "no details"}` : `The round ended as ${output.status}.`);
  }
  const content = (id: string): unknown => Reflect.get(Object(output.steps.find((entry) => entry.nodeId === id)?.output), "content");
  return { task: (content("choose") as { task: Task }).task, work: content("settle") as Work };
}
