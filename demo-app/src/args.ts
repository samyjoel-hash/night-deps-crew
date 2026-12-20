import minimist from "minimist";

export interface DeskArgs {
  port: number;
  config: string;
  webhook?: string;
  help: boolean;
}

export const USAGE = `Usage: npm start -- [options]

  -p, --port <number>    Port to listen on (default 3000)
  -c, --config <file>    YAML config file (default config/desk.yaml)
      --webhook <url>    URL to call when a ticket is opened
  -h, --help             Show this help
`;

export function parseArgs(argv: string[]): DeskArgs {
  const unknown: string[] = [];
  const args = minimist(argv, {
    string: ["port", "config", "webhook"],
    boolean: ["help"],
    alias: { p: "port", c: "config", h: "help" },
    default: { port: "3000", config: "config/desk.yaml" },
    unknown: (arg) => {
      unknown.push(arg);
      return false;
    },
  });
  if (unknown.length > 0) throw new Error(`Unknown option: ${unknown.join(", ")}`);
  const port = Number(args.port);
  if (!Number.isInteger(port) || port < 0 || port > 65_535) throw new Error(`Not a port number: ${args.port}`);
  return { port, config: args.config, webhook: args.webhook, help: args.help };
}
