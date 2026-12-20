import express, { type Express, type NextFunction, type Request, type Response } from "express";
import { readToken } from "./auth.ts";
import { clientStatus } from "./clients.ts";
import type { DeskConfig } from "./config.ts";
import { notifyNewTicket } from "./notify.ts";
import { renderTicketPage } from "./pages.ts";
import { describeDue, isOverdue } from "./sla.ts";
import type { TicketStore } from "./store.ts";
import type { Ticket } from "./types.ts";
import { checkComment, checkNewTicket } from "./validation.ts";

export interface DeskOptions {
  store: TicketStore;
  config: DeskConfig;
  secret: string;
  now?: () => Date;
}

function queryText(value: unknown): string | undefined {
  return typeof value === "string" ? value : undefined;
}

export function createApp({ store, config, secret, now = () => new Date() }: DeskOptions): Express {
  const app = express();
  app.disable("x-powered-by");
  app.use(express.json({ limit: "50kb" }));

  const describe = (ticket: Ticket) => ({
    ...ticket,
    due: describeDue(ticket, config.slaHours, now()),
    overdue: isOverdue(ticket, config.slaHours, now()),
  });

  const requireClient = (req: Request, res: Response, next: NextFunction): void => {
    const version = req.get("x-desk-client");
    if (version !== undefined && clientStatus(version, config.minClientVersion) !== "supported") {
      res.status(426).json({ error: `client ${config.minClientVersion} or newer is required` });
      return;
    }
    next();
  };

  const requireStaff = (req: Request, res: Response, next: NextFunction): void => {
    const token = /^Bearer (\S+)$/.exec(req.get("authorization") ?? "")?.[1];
    const user = token === undefined ? undefined : readToken(token, secret);
    if (!user) {
      res.status(401).json({ error: "sign in first" });
      return;
    }
    res.locals.user = user;
    next();
  };

  app.use(requireClient);

  app.get("/health", (_req, res) => {
    res.json({ name: config.name, open: store.countOpenByPriority() });
  });

  app.post("/tickets", async (req, res, next) => {
    try {
      const checked = checkNewTicket(req.body);
      if (!checked.ok) {
        res.status(400).json({ errors: checked.errors });
        return;
      }
      const ticket = store.open(checked.value, now());
      const webhook = config.webhookUrl ? await notifyNewTicket(config.webhookUrl, ticket) : undefined;
      res.status(201).json({ ticket: describe(ticket), webhook });
    } catch (error) {
      next(error);
    }
  });

  app.get("/tickets", requireStaff, (req, res) => {
    const tickets = store.list({ status: queryText(req.query.status), priority: queryText(req.query.priority) });
    res.json({ tickets: tickets.map(describe) });
  });

  app.get<{ id: string }>("/tickets/:id", requireStaff, (req, res) => {
    const ticket = store.get(req.params.id);
    if (!ticket) {
      res.status(404).json({ error: "no such ticket" });
      return;
    }
    if (req.accepts(["json", "html"]) === "html") {
      res.type("html").send(renderTicketPage(ticket, config, now()));
      return;
    }
    res.json({ ticket: describe(ticket) });
  });

  app.post<{ id: string }>("/tickets/:id/comments", requireStaff, (req, res) => {
    const checked = checkComment(req.body);
    if (!checked.ok) {
      res.status(400).json({ errors: checked.errors });
      return;
    }
    const comment = { author: res.locals.user.name, body: checked.value, at: now().toISOString() };
    const ticket = store.addComment(req.params.id, comment);
    if (!ticket) {
      res.status(404).json({ error: "no such ticket" });
      return;
    }
    res.status(201).json({ ticket: describe(ticket) });
  });

  app.post<{ id: string }>("/tickets/:id/close", requireStaff, (req, res) => {
    const ticket = store.close(req.params.id);
    if (!ticket) {
      res.status(404).json({ error: "no such ticket" });
      return;
    }
    res.json({ ticket: describe(ticket) });
  });

  app.all("*", (_req, res) => {
    res.status(404).json({ error: "no such page" });
  });

  app.use((error: Error & { status?: number }, _req: Request, res: Response, _next: NextFunction) => {
    const status = error.status ?? 500;
    res.status(status).json({ error: status < 500 ? error.message : "something went wrong" });
  });

  return app;
}
