import { afterEach, mock, test } from "node:test";
import assert from "node:assert/strict";
import { CHAT_MODES, getChatHistory, getChatPage, sendChatMessage } from "../src/lib/chat-api.js";

afterEach(() => mock.restoreAll());
test("chat modes and paginated history preserve credentialed request and response contracts", async () => {
  const calls = [];
  mock.method(globalThis, "fetch", async (url, options) => {
    calls.push({ url, options });
    const data = options.method === "POST" ? { reply: "Hello." } : { messages: [{ role: "assistant", content: "Earlier reply" }], hasMore: false, nextBefore: null };
    return new Response(JSON.stringify(data), { headers: { "Content-Type": "application/json" } });
  });
  assert.equal((await getChatHistory("cislo", CHAT_MODES.DAILY)).length, 1);
  const page = await getChatPage("cislo", CHAT_MODES.STORY, { before: 10 });
  assert.equal(page.nextBefore, null);
  assert.equal(calls[1].url, "/api/game/chat/cislo?mode=story&before=10");
  assert.equal(await sendChatMessage("cislo", CHAT_MODES.STORY, " Hello "), "Hello.");
  assert.deepEqual(JSON.parse(calls[2].options.body), { mode: "story", message: "Hello" });
  assert.ok(calls.every(({ options }) => options.credentials === "include" && options.cache === "no-store"));
});
test("chat validation, server errors and cancellation do not return browser fallback history", async () => {
  await assert.rejects(getChatPage("../unknown", CHAT_MODES.DAILY));
  await assert.rejects(getChatPage("cislo", "forged"));
  await assert.rejects(sendChatMessage("cislo", CHAT_MODES.DAILY, " "));
  mock.method(globalThis, "fetch", async () => new Response(JSON.stringify({ detail: "The database is unavailable." }), { status: 503 }));
  await assert.rejects(getChatHistory("cislo", CHAT_MODES.DAILY), (error) => error.status === 503 && error.message.includes("database"));
  mock.restoreAll();
  mock.method(globalThis, "fetch", async () => { throw new DOMException("Aborted", "AbortError"); });
  await assert.rejects(getChatPage("cislo", CHAT_MODES.DAILY), { name: "AbortError" });
});
