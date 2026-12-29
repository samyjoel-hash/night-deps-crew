/** The one package update a repair run may install. */
export interface InstallTarget {
  name: string;
  version: string;
}

const FLAGS = new Set(["--save-exact", "-E", "--save-dev", "-D", "--ignore-scripts", "--no-fund", "--no-audit", "--silent"]);
const EXACT_VERSION = /^\d+\.\d+\.\d+$/;

/** The DefinitelyTyped package for a name: express -> @types/express, @scope/pkg -> @types/scope__pkg. */
export function typesPackage(name: string): string {
  return `@types/${name.replace(/^@/, "").replace("/", "__")}`;
}

function splitSpec(spec: string): { name: string; version: string | undefined } {
  const at = spec.lastIndexOf("@");
  return at > 0 ? { name: spec.slice(0, at), version: spec.slice(at + 1) } : { name: spec, version: undefined };
}

function mayInstall(spec: string, target: InstallTarget): boolean {
  const { name, version } = splitSpec(spec);
  if (name === target.name) return version === target.version;
  return name === typesPackage(target.name) && version !== undefined && EXACT_VERSION.test(version);
}

/** Takes off what a model likes to add around a command: the way into demo-app and a shortened output. */
function bare(command: string): string {
  return command
    .trim()
    .replace(/^cd (\.\/)?demo-app && /, "")
    .replace(/( 2>&1)?( \| tail -(n )?\d{1,3})?$/, "");
}

/** Whether a command only runs the demo app's checks. */
export function isCheck(command: string): boolean {
  return bare(command) === "npm run check";
}

/**
 * Whether a command is only the npm install this task is for. It accepts the package at its exact version and its
 * @types package, in one plain npm command. Anything else, shell tricks included, is refused.
 */
export function isAllowedInstall(command: string, target: InstallTarget): boolean {
  const plain = bare(command);
  if (!/^[\w@./ -]+$/.test(plain)) return false;
  const [program, verb, ...rest] = plain.split(/ +/);
  if (program !== "npm") return false;
  const specs = rest.filter((word) => !word.startsWith("-"));
  if (specs.length === 0 || rest.some((word) => word.startsWith("-") && !FLAGS.has(word))) return false;
  if (verb === "install" || verb === "i") return specs.every((spec) => mayInstall(spec, target));
  if (verb === "uninstall") return specs.every((spec) => spec === typesPackage(target.name));
  return false;
}
