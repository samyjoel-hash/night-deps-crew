import { readFileSync } from "node:fs";
import yaml from "js-yaml";
import _ from "lodash";
import { PRIORITIES, type Priority } from "./types.ts";

export interface DeskConfig {
  name: string;
  minClientVersion: string;
  slaHours: Record<Priority, number>;
  webhookUrl?: string;
}

const DEFAULTS: DeskConfig = {
  name: "Support Desk",
  minClientVersion: "1.0.0",
  slaHours: { urgent: 4, high: 12, normal: 48, low: 120 },
};

export function parseConfig(text: string): DeskConfig {
  const raw: unknown = yaml.safeLoad(text) ?? {};
  if (!_.isPlainObject(raw)) {
    throw new TypeError("The config file must hold a map of settings.");
  }
  const config: DeskConfig = _.merge({}, DEFAULTS, raw);
  for (const priority of PRIORITIES) {
    const hours = config.slaHours[priority];
    if (!_.isFinite(hours) || hours <= 0) {
      throw new RangeError(`slaHours.${priority} must be a positive number of hours.`);
    }
  }
  return config;
}

export function loadConfig(path: string): DeskConfig {
  return parseConfig(readFileSync(path, "utf8"));
}
