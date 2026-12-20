import Handlebars from "handlebars";
import type { DeskConfig } from "./config.ts";
import { renderComment } from "./render.ts";
import { describeDue, formatDay, isOverdue } from "./sla.ts";
import type { Ticket } from "./types.ts";

const ticketPage = Handlebars.compile(`<!doctype html>
<html lang="en">
<head><meta charset="utf-8"><title>{{subject}} - {{deskName}}</title></head>
<body>
<h1>{{subject}}</h1>
<p>Opened {{openedAt}} by {{requester}}. Priority: {{priority}}.</p>
{{#if closed}}<p>Closed.</p>{{else}}<p>{{#if overdue}}Overdue, was due{{else}}Due{{/if}} {{due}}.</p>{{/if}}
{{#each comments}}
<section><h2>{{author}}, {{at}}</h2>{{{html}}}</section>
{{else}}
<p>No comments yet.</p>
{{/each}}
</body>
</html>
`);

export function renderTicketPage(ticket: Ticket, config: DeskConfig, now: Date): string {
  return ticketPage({
    deskName: config.name,
    subject: ticket.subject,
    requester: ticket.requester,
    priority: ticket.priority,
    openedAt: formatDay(ticket.openedAt),
    closed: ticket.status === "closed",
    overdue: isOverdue(ticket, config.slaHours, now),
    due: describeDue(ticket, config.slaHours, now),
    comments: ticket.comments.map((comment) => ({
      author: comment.author,
      at: formatDay(comment.at),
      html: renderComment(comment.body),
    })),
  });
}
