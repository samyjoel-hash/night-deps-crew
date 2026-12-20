import { parseArgs, USAGE } from "./args.ts";
import { loadConfig } from "./config.ts";
import { createApp } from "./server.ts";
import { TicketStore } from "./store.ts";
import { isWebhookUrl } from "./validation.ts";

function start(): void {
  const args = parseArgs(process.argv.slice(2));
  if (args.help) {
    console.log(USAGE);
    return;
  }
  const secret = process.env.DESK_SECRET;
  if (!secret) throw new Error("Set DESK_SECRET to a long random string first.");

  const config = loadConfig(args.config);
  const webhookUrl = args.webhook ?? config.webhookUrl;
  if (webhookUrl !== undefined && !isWebhookUrl(webhookUrl)) throw new Error(`Not a webhook URL: ${webhookUrl}`);

  const app = createApp({ store: new TicketStore(), config: { ...config, webhookUrl }, secret });
  app.listen(args.port, () => console.log(`${config.name} is listening on port ${args.port}`));
}

try {
  start();
} catch (error) {
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 1;
}
