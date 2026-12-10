/** What every route handler receives. */
import type { Config, Deps, Env } from "./env";
import type { Ledger } from "./ledger";

export interface Ctx {
  req: Request;
  url: URL;
  env: Env;
  cfg: Config;
  deps: Deps;
  ledger: Ledger;
  /** One clock reading per request, from deps.now(). */
  now: number;
  /** The client address (CF-Connecting-IP, or CF-Connecting-IPv6 behind Pseudo IPv4), or null. */
  ip: string | null;
  /** The verified Clerk user (browser and admin routes), "cli" for an admin-signed request, or null. */
  userId: string | null;
  /** The Clerk session id of that user, when the token carries one. */
  sessionId: string | null;
  /** Path parameters captured by the route pattern. */
  params: string[];
  /** The raw body, already read and authenticated (worker-to-worker routes and admin-signed requests). */
  body: Uint8Array | null;
}

export type Handler = (ctx: Ctx) => Promise<Response>;
