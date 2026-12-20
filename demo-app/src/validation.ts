import validator from "validator";
import { PRIORITIES, type NewTicket, type Priority } from "./types.ts";

export type Checked<T> = { ok: true; value: T } | { ok: false; errors: string[] };

function textField(input: unknown, key: string): string {
  if (typeof input !== "object" || input === null) return "";
  const value: unknown = Reflect.get(input, key);
  return typeof value === "string" ? validator.trim(value) : "";
}

function isPriority(value: string): value is Priority {
  return PRIORITIES.some((priority) => priority === value);
}

export function checkNewTicket(input: unknown): Checked<NewTicket> {
  const errors: string[] = [];
  const subject = textField(input, "subject");
  const requester = textField(input, "requester");
  const priority = textField(input, "priority") || "normal";

  if (!validator.isLength(subject, { min: 3, max: 120 })) errors.push("subject must be 3 to 120 characters");
  if (!validator.isEmail(requester)) errors.push("requester must be an email address");
  if (!isPriority(priority)) {
    errors.push(`priority must be one of ${PRIORITIES.join(", ")}`);
    return { ok: false, errors };
  }
  if (errors.length > 0) return { ok: false, errors };
  return { ok: true, value: { subject, requester: requester.toLowerCase(), priority } };
}

export function checkComment(input: unknown): Checked<string> {
  const body = textField(input, "body");
  if (!validator.isLength(body, { min: 1, max: 5000 })) {
    return { ok: false, errors: ["body must be 1 to 5000 characters"] };
  }
  return { ok: true, value: body };
}

export function isWebhookUrl(value: string): boolean {
  return validator.isURL(value, { protocols: ["http", "https"], require_protocol: true, require_tld: false });
}
