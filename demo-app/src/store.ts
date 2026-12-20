import _ from "lodash";
import { newTicketId } from "./ids.ts";
import { PRIORITIES, type NewTicket, type Priority, type Ticket, type TicketComment } from "./types.ts";

export interface TicketFilter {
  status?: string;
  priority?: string;
}

export class TicketStore {
  readonly #tickets = new Map<string, Ticket>();

  open(input: NewTicket, now: Date): Ticket {
    const ticket: Ticket = {
      id: newTicketId(),
      ...input,
      status: "open",
      openedAt: now.toISOString(),
      comments: [],
    };
    this.#tickets.set(ticket.id, ticket);
    return _.cloneDeep(ticket);
  }

  get(id: string): Ticket | undefined {
    return _.cloneDeep(this.#tickets.get(id));
  }

  /** Most urgent first, then oldest first. */
  list(filter: TicketFilter = {}): Ticket[] {
    const matching = [...this.#tickets.values()].filter(_.matches(_.omitBy(filter, _.isUndefined)));
    const sorted = _.orderBy(matching, [(ticket) => PRIORITIES.indexOf(ticket.priority), "openedAt"], ["asc", "asc"]);
    return _.cloneDeep(sorted);
  }

  countOpenByPriority(): Record<Priority, number> {
    const open = this.list({ status: "open" });
    return { urgent: 0, high: 0, normal: 0, low: 0, ..._.countBy(open, "priority") };
  }

  addComment(id: string, comment: TicketComment): Ticket | undefined {
    const ticket = this.#tickets.get(id);
    if (!ticket) return undefined;
    ticket.comments.push({ ...comment });
    return _.cloneDeep(ticket);
  }

  close(id: string): Ticket | undefined {
    const ticket = this.#tickets.get(id);
    if (!ticket) return undefined;
    ticket.status = "closed";
    return _.cloneDeep(ticket);
  }
}
