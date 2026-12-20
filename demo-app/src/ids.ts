import uuidv4 from "uuid/v4.js";

export function newTicketId(): string {
  return `T-${uuidv4()}`;
}
