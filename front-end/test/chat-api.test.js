import { afterEach, mock, test } from "node:test";
import assert from "node:assert/strict";
import { getChatHistory, getChatPage, sendChatMessage } from "../src/lib/chat-api.js";

afterEach(() => mock.restoreAll());
test("unified chat and paginated history preserve credentialed request and response contracts", async () => {
  const calls = [];
  mock.method(globalThis, "fetch", async (url, options) => {
    calls.push({ url, options });
    const data = options.method === "POST" ? { reply: "Hello." } : { messages: [{ role: "assistant", content: "Earlier reply" }], hasMore: false, nextBefore: null };
    return new Response(JSON.stringify(data), { headers: { "Content-Type": "application/json" } });
  });
  assert.equal((await getChatHistory("cislo")).length, 1);
  assert.equal(calls[0].url, "/api/game/chat/cislo");
  const page = await getChatPage("cislo", { before: 10 });
  assert.equal(page.nextBefore, null);
  assert.equal(calls[1].url, "/api/game/chat/cislo?before=10");
  assert.equal(await sendChatMessage("cislo", " Hello "), "Hello.");
  assert.deepEqual(JSON.parse(calls[2].options.body), { message: "Hello" });
  assert.ok(calls.every(({ options }) => options.credentials === "include" && options.cache === "no-store"));
});
test("chat validation, server errors and cancellation do not return browser fallback history", async () => {
  await assert.rejects(getChatPage("../unknown"));
  await assert.rejects(getChatPage("cislo", { before: "forged" }));
  await assert.rejects(sendChatMessage("cislo", " "));
  mock.method(globalThis, "fetch", async () => new Response(JSON.stringify({ detail: "The database is unavailable." }), { status: 503 }));
  await assert.rejects(getChatHistory("cislo"), (error) => error.status === 503 && error.message.includes("database"));
  mock.restoreAll();
  mock.method(globalThis, "fetch", async () => { throw new DOMException("Aborted", "AbortError"); });
  await assert.rejects(getChatPage("cislo"), { name: "AbortError" });
});

test("history accepts unpaginated responses and rejects cursors that cannot load an older page", async () => {
  const messages = [{ role: "assistant", content: "Earlier reply" }];
  mock.method(globalThis, "fetch", async () => Response.json({ messages }));
  assert.deepEqual(await getChatPage("cislo"), { messages, hasMore: false, nextBefore: null });
  globalThis.fetch.mock.mockImplementation(async () => Response.json({ messages, hasMore: true, nextBefore: 50 }));
  assert.equal((await getChatPage("cislo", { before: 100 })).nextBefore, 50);
  await assert.rejects(getChatPage("cislo", { before: 50 }), /invalid history cursor/);
  globalThis.fetch.mock.mockImplementation(async () => Response.json({ messages, hasMore: true }));
  await assert.rejects(getChatPage("cislo"), /invalid history cursor/);
});
