/**
 * TEST-ONLY: serves the in-memory local service (app/test/local-service.ts)
 * over HTTP for Playwright. Labelled "LOCAL DEVNET · NO CHAIN" in the UI.
 */
import { createLocalService } from "../test/local-service.ts";

const port = Number(process.env.SIEVE_E2E_API_PORT ?? 28931);
const service = createLocalService();

Bun.serve({
  port,
  hostname: "127.0.0.1",
  async fetch(request) {
    const url = new URL(request.url);
    if (url.pathname.startsWith("/__test/attack")) {
      const body = (await request.json()) as Partial<typeof service.attacks>;
      Object.assign(service.attacks, body);
      return Response.json(service.attacks);
    }
    return service.handle(request);
  },
});
console.log(`local test service on http://127.0.0.1:${port}`);
