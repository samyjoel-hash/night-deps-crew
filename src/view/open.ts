// Opens the three live windows in macOS Terminal: npm run watch
import { spawnSync } from "node:child_process";
import { join } from "node:path";
import { ACTORS, type Actor } from "./render.ts";

const SCRIPT = `on run argv
  tell application "Terminal"
    activate
    set live to do script (item 1 of argv)
    set custom title of live to item 2 of argv
    set left to (item 3 of argv) as integer
    set bounds of (first window whose tabs contains live) to {left, 40, left + 560, 860}
  end tell
end run`;

const quote = (word: string) => `'${word.replaceAll("'", `'\\''`)}'`;

for (const [index, actor] of (Object.keys(ACTORS) as Actor[]).entries()) {
  const command = `clear; exec ${quote(process.execPath)} ${quote(join(import.meta.dirname, "window.ts"))} ${actor}`;
  const result = spawnSync("osascript", ["-e", SCRIPT, command, ACTORS[actor].name, String(index * 570)], { encoding: "utf8", timeout: 30_000 });
  if (result.status !== 0) {
    console.error(`Could not open the ${ACTORS[actor].name} window: ${result.stderr.trim()}`);
    process.exitCode = 1;
  }
}
