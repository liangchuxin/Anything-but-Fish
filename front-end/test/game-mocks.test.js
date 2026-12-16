import assert from "node:assert/strict";
import test from "node:test";
import { getResponse } from "msw/utils/get-response";
import { chapters } from "../../back-end/src/data/chapters.js";
import { getChapterMenu, getChapterProgress, saveChapterProgress, completeChapter } from "../src/lib/chapter-api.js";
import { gameRequest, completeGuide, updateSettings, saveGame, loadGame } from "../src/lib/game-api.js";
import { createGameHandlers } from "../src/mocks/handlers.js";

const baseUrl = "https://preview.test/api";
const [coin, bench] = chapters;

// Run the real client validators against the handlers entirely in memory.
function preview(t, scenario) {
  const handlers = createGameHandlers({ baseUrl, scenario, delayMs: 0 });
  t.mock.method(globalThis, "fetch", (path, init) => getResponse(handlers, new Request(new URL(path, baseUrl), init)));
}

test("demo follows both chapters in server reading order with one-time unlocks and rewards", async (t) => {
  preview(t);
  assert.deepEqual((await getChapterMenu()).continue, { chapterId: coin.id, entryId: 1001 });
  assert.deepEqual((await gameRequest("characters")).characters.map((item) => item.name), ["cislo"]);
  await assert.rejects(getChapterProgress(bench.id), { status: 403 });
  await assert.rejects(saveChapterProgress(coin.id, 1002), { status: 409 });
  const unlocked = [];
  for (const entryId of coin.entryIds) {
    const result = await saveChapterProgress(coin.id, entryId);
    unlocked.push(...(result.unlockedCharacters ?? []).map(({ name }) => [entryId, name]));
  }
  assert.deepEqual(unlocked, [[1002, "ivan"], [1003, "ona"]]);
  assert.deepEqual((await completeChapter(coin.id)).awardedItems, [{ itemId: "ancient-coin", count: 1 }]);
  assert.deepEqual((await completeChapter(coin.id)).awardedItems, []);
  assert.deepEqual((await getChapterMenu()).continue, { chapterId: bench.id, entryId: 2001 });
  for (const entryId of bench.entryIds) {
    const result = await saveChapterProgress(bench.id, entryId);
    assert.deepEqual(result.awardedItems ?? [], entryId === 2066 ? [{ itemId: "butterfly-specimen", count: 1 }] : []);
  }
  assert.deepEqual((await completeChapter(bench.id)).awardedItems, []);
  assert.deepEqual((await gameRequest("inventory")).items.map((item) => item.id), ["ancient-coin", "butterfly-specimen"]);
  assert.deepEqual((await gameRequest("collections")).items.map((item) => item.id), ["photo-1", "photo-2"]);
  assert.deepEqual((await gameRequest("plots")).categories[1].entries.map((item) => item.id), [coin.id, bench.id]);
  await saveChapterProgress(coin.id, 1002);
  assert.deepEqual((await getChapterMenu()).continue, { chapterId: coin.id, entryId: 1002 });
});

test("settings, guide preferences and saves belong to one preview instance", async (t) => {
  preview(t);
  const settings = { language: "zh", soundVolume: 0, ambientVolume: 32 };
  await updateSettings(settings);
  assert.deepEqual((await gameRequest("settings")).settings, settings);
  await completeGuide("collectionsGuideSeen");
  assert.equal((await gameRequest("onboarding")).collectionsGuideSeen, true);
  const position = { chapterTitle: coin.title, page: 1 };
  await assert.rejects(saveGame("slot-1", position), { status: 403 });
  await saveChapterProgress(coin.id, 1001);
  await saveGame("slot-1", position);
  assert.deepEqual(await loadGame("slot-1"), position);
  preview(t);
  assert.deepEqual((await gameRequest("settings")).settings, (await gameRequest("settings/defaults")).settings);
  assert.equal((await gameRequest("onboarding")).collectionsGuideSeen, false);
  assert.ok((await gameRequest("saves")).slots.every(({ save }) => save === null));
});

test("even in the error scenario, authentication and NPC chat are never intercepted", async (t) => {
  preview(t, "error");
  await assert.rejects(gameRequest("inventory"), { status: 503 });
  assert.equal(await fetch("/api/auth/register", { method: "POST" }), undefined);
  assert.equal(await fetch("/api/auth/me"), undefined);
  assert.equal(await fetch("/api/game/chat/ona", { method: "POST" }), undefined);
});
