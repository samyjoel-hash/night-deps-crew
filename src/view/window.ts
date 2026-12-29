// One live window: node src/view/window.ts scout|keeper|mechanic. It only reads the log, so closing it changes nothing.
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { ACTORS, type Actor, Renderer } from "./render.ts";
import { latestLog, Tail } from "./tail.ts";

const root = join(import.meta.dirname, "..", "..");
const HEADER = 3;

function isActor(value: string | undefined): value is Actor {
  return value !== undefined && Object.hasOwn(ACTORS, value);
}

const actor = process.argv[2];
if (!isActor(actor)) throw new Error("Say which window to show: scout, keeper or mechanic.");
const { name, job, banner } = ACTORS[actor];
const out = process.stdout;

function header(task: string): void {
  const width = out.columns || 80;
  const clock = new Date().toLocaleTimeString("en-GB");
  const title = ` ${name} - ${job}`;
  const now = ` Task: ${task || "none right now"}`;
  // Save the cursor, write the two header lines at the top, and put the cursor back.
  out.write(`\u001b7\u001b[1;1H${banner(title.padEnd(width - clock.length - 1).slice(0, width - clock.length - 1) + clock + " ")}`);
  out.write(`\u001b[2;1H${banner(now.padEnd(width).slice(0, width))}\u001b8`);
}

/** Keeps the header still while everything below it scrolls. */
function layout(): void {
  const rows = out.rows || 24;
  out.write(`\u001b[2J\u001b[${HEADER + 1};${rows}r\u001b[${rows};1H`);
}

out.write(`\u001b]0;${name}\u0007`);
layout();
let tail: Tail | undefined;
let renderer = new Renderer(actor);
out.on("resize", () => {
  layout();
  header(renderer.task);
});
for (;;) {
  const file = latestLog(root);
  if (file && file !== tail?.file) {
    tail = new Tail(file);
    renderer = new Renderer(actor);
  }
  for (const event of tail?.next() ?? []) {
    for (const line of renderer.render(event)) out.write(`${line}\n`);
  }
  header(renderer.task);
  await sleep(250);
}
