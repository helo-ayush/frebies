/** frebies credit ledger Worker entry point. */
import { createApp } from "./app";
import type { Env } from "./env";

const app = createApp();

export default {
  fetch: (req, env) => app.fetch(req, env),
  scheduled: (controller, env) => app.scheduled(controller, env),
} satisfies ExportedHandler<Env>;
