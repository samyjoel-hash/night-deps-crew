// A whole crew in its own process, so a test can kill it. It reads its settings as JSON on standard input.
import { text } from "node:stream/consumers";
import { functionModel } from "@future-agi/omega-core/testing";
import { runNight } from "../../src/crew.ts";
import type { Settings } from "../../src/settings.ts";

const settings = JSON.parse(await text(process.stdin)) as Settings;

/** Chooses the last task on the list, so the tests can tell its choice from the fallback's. */
const model = functionModel({
  id: settings.model,
  respond: (request) => {
    if (JSON.stringify(request.messages).includes("Facts of the shift")) {
      const voice = "Good morning. {needs} for you, {failed} failed, {merged} merged.";
      return { content: JSON.stringify({ opening: "A quiet one.", closing: "Mind the step.", voice }), usage: { inputTokens: 500, outputTokens: 50 } };
    }
    const ids = [...JSON.stringify(request.messages).matchAll(/- id ([\w.-]+):/g)].map((match) => match[1]);
    return { content: JSON.stringify({ id: ids.at(-1), reason: "it is last" }), usage: { inputTokens: 500, outputTokens: 50 } };
  },
});

await runNight(settings, model);
