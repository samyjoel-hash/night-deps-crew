import semver from "semver";

export type ClientStatus = "supported" | "outdated" | "unknown";

export function clientStatus(version: string, minVersion: string): ClientStatus {
  const parsed = semver.valid(version);
  if (parsed === null) return "unknown";
  return semver.lt(parsed, minVersion) ? "outdated" : "supported";
}
