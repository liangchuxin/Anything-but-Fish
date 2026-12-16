import { setupWorker } from "msw/browser";
import { createGameHandlers } from "./handlers.js";

export async function startGameMocks() {
  const worker = setupWorker(...createGameHandlers({
    baseUrl: new URL(import.meta.env.VITE_API_BASE_URL || "/api", location.href).href,
    scenario: import.meta.env.VITE_MOCK_SCENARIO || "demo",
    delayMs: Number(import.meta.env.VITE_MOCK_DELAY_MS ?? 250),
  }));
  await worker.start({
    serviceWorker: { url: `${import.meta.env.BASE_URL}mockServiceWorker.js` },
    onUnhandledFrame: "bypass",
    quiet: true,
  });
}
