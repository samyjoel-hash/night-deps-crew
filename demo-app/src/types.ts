export const PRIORITIES = ["urgent", "high", "normal", "low"] as const;

export type Priority = (typeof PRIORITIES)[number];

export type Status = "open" | "closed";

export interface TicketComment {
  author: string;
  body: string;
  at: string;
}

export interface Ticket {
  id: string;
  subject: string;
  requester: string;
  priority: Priority;
  status: Status;
  openedAt: string;
  comments: TicketComment[];
}

export interface NewTicket {
  subject: string;
  requester: string;
  priority: Priority;
}
