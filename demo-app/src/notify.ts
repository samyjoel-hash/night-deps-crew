import axios from "axios";
import type { Ticket } from "./types.ts";

export type Delivery = { delivered: true; status: number } | { delivered: false; reason: string };

/** Tells a webhook about a new ticket. A webhook that is down never stops the ticket from being opened. */
export async function notifyNewTicket(url: string, ticket: Ticket, timeoutMs = 2000): Promise<Delivery> {
  const payload = { event: "ticket.opened", id: ticket.id, subject: ticket.subject, priority: ticket.priority };
  try {
    const response = await axios.post(url, payload, { timeout: timeoutMs, maxRedirects: 0 });
    return { delivered: true, status: response.status };
  } catch (error) {
    if (!axios.isAxiosError(error)) throw error;
    if (error.response) return { delivered: false, reason: `webhook answered ${error.response.status}` };
    return { delivered: false, reason: error.code ?? error.message };
  }
}
