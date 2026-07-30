/**
 * Tiny SSE event bus for the live dashboard.
 *
 * The server broadcasts its own lifecycle (commit anchored / reveal / draw
 * sold) and relays agent-side steps posted to /events/publish. Demo-grade by
 * design: the publish endpoint is open on localhost so the agent process can
 * narrate without sharing memory with the server.
 */
import type { Request, Response } from "express";

export interface BusEvent {
  t: number;
  kind: string;
  [key: string]: unknown;
}

const clients = new Set<Response>();
const history: BusEvent[] = [];
const HISTORY_LIMIT = 200;

export function broadcast(kind: string, data: Record<string, unknown> = {}): void {
  const event: BusEvent = { t: Date.now(), kind, ...data };
  history.push(event);
  if (history.length > HISTORY_LIMIT) history.shift();
  const frame = `data: ${JSON.stringify(event)}\n\n`;
  for (const res of clients) res.write(frame);
}

export function sseHandler(req: Request, res: Response): void {
  res.set({
    "Content-Type": "text/event-stream",
    "Cache-Control": "no-cache",
    Connection: "keep-alive",
  });
  res.flushHeaders();
  // replay recent history so a freshly-opened dashboard isn't blank
  for (const event of history) res.write(`data: ${JSON.stringify(event)}\n\n`);
  clients.add(res);
  req.on("close", () => clients.delete(res));
}

export function publishHandler(req: Request, res: Response): void {
  const { kind, ...data } = (req.body ?? {}) as Record<string, unknown>;
  if (typeof kind !== "string" || kind.length === 0 || kind.length > 40) {
    res.status(400).json({ error: "body must include a short string `kind`" });
    return;
  }
  broadcast(kind, data);
  res.json({ ok: true });
}
