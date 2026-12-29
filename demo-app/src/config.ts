import { readFileSync, realpathSync } from "node:fs";
import { join, resolve, sep } from "node:path";
import yaml from "js-yaml";
import _ from "lodash";
import { PRIORITIES, type Priority } from "./types.ts";
import { isWebhookUrl } from "./validation.ts";

const APP_FOLDER = realpathSync(join(import.meta.dirname, ".."));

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
  if (config.webhookUrl !== undefined && !(_.isString(config.webhookUrl) && isWebhookUrl(config.webhookUrl))) {
    throw new TypeError(`Not a webhook URL: ${config.webhookUrl}`);
  }
  return config;
}

/** Reads a config file. Only files inside the app's folder are read, and a link cannot lead out of it. */
export function loadConfig(path: string): DeskConfig {
  const file = realpathSync(resolve(APP_FOLDER, path));
  if (!file.startsWith(APP_FOLDER + sep)) throw new Error("The config file must be inside the app's folder.");
  return parseConfig(readFileSync(file, "utf8"));
}
