import moment from "moment";
import type { Priority, Ticket } from "./types.ts";

export function dueAt(ticket: Ticket, slaHours: Record<Priority, number>): string {
  return moment.utc(ticket.openedAt).add(slaHours[ticket.priority], "hours").toISOString();
}

export function isOverdue(ticket: Ticket, slaHours: Record<Priority, number>, now: Date): boolean {
  return ticket.status === "open" && moment.utc(now).isAfter(dueAt(ticket, slaHours));
}

export function describeDue(ticket: Ticket, slaHours: Record<Priority, number>, now: Date): string {
  return moment.utc(dueAt(ticket, slaHours)).from(moment.utc(now));
}

export function formatDay(iso: string): string {
  return moment.utc(iso).format("D MMM YYYY, HH:mm [UTC]");
}
