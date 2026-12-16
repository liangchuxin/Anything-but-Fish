import assert from "node:assert/strict";
import { afterEach, mock, test } from "node:test";
import { gameRequest, saveGame, loadGame, updateSettings, completeGuide } from "../src/lib/game-api.js";

afterEach(() => mock.restoreAll());

test("story guide reads and completion use the account cookie and confirm the saved state", async () => {
  const calls = [];
  mock.method(globalThis, "fetch", async (url, options) => {
    calls.push([url, options.method, options.body]);
    assert.equal(options.credentials, "include");
    assert.equal(options.cache, "no-store");
    return Response.json({ storyGuideSeen: options.method === "PATCH", mainMenuGuideSeen: false });
  });
  assert.deepEqual(await gameRequest("onboarding"), { storyGuideSeen: false, mainMenuGuideSeen: false });
  assert.deepEqual(await completeGuide("storyGuideSeen"), { storyGuideSeen: true, mainMenuGuideSeen: false });
  assert.deepEqual(calls, [
    ["/api/game/onboarding", "GET", undefined],
    ["/api/game/onboarding", "PATCH", '{"storyGuideSeen":true}'],
  ]);
  globalThis.fetch.mock.mockImplementation(async () => Response.json({ storyGuideSeen: false, mainMenuGuideSeen: true }));
  await assert.rejects(completeGuide("storyGuideSeen"), /invalid response/);
  globalThis.fetch.mock.mockImplementation(async () => Response.json({ storyGuideSeen: "false", mainMenuGuideSeen: false }));
  await assert.rejects(gameRequest("onboarding"), /invalid response/);
});

test("main menu completion sends only its own flag and requires its own confirmation", async () => {
  const fetch = mock.method(globalThis, "fetch", async (_url, options) => {
    assert.deepEqual(JSON.parse(options.body), { mainMenuGuideSeen: true });
    return Response.json({ storyGuideSeen: false, mainMenuGuideSeen: true });
  });
  assert.deepEqual(await completeGuide("mainMenuGuideSeen"), { storyGuideSeen: false, mainMenuGuideSeen: true });
  await assert.rejects(completeGuide("other"), /Unknown guide/);
  assert.equal(fetch.mock.callCount(), 1);
  fetch.mock.mockImplementation(async () => Response.json({ storyGuideSeen: true, mainMenuGuideSeen: false }));
  await assert.rejects(completeGuide("mainMenuGuideSeen"), /invalid response/);
  fetch.mock.mockImplementation(async () => Response.json({ storyGuideSeen: true }));
  await assert.rejects(gameRequest("onboarding"), /invalid response/);
});

test("collections guide accepts older reads but requires confirmation when saving", async () => {
  const old = { storyGuideSeen: true, mainMenuGuideSeen: false };
  const fetch = mock.method(globalThis, "fetch", async () => Response.json(old));
  assert.deepEqual(await gameRequest("onboarding"), old);
  await assert.rejects(completeGuide("collectionsGuideSeen"), /invalid response/);
  fetch.mock.mockImplementation(async (_url, options) => {
    assert.equal(options.method, "PATCH");
    assert.deepEqual(JSON.parse(options.body), { collectionsGuideSeen: true });
    return Response.json({ ...old, collectionsGuideSeen: true });
  });
  assert.equal((await completeGuide("collectionsGuideSeen")).collectionsGuideSeen, true);
  fetch.mock.mockImplementation(async () => Response.json({ ...old, collectionsGuideSeen: "true" }));
  await assert.rejects(gameRequest("onboarding"), /invalid response/);
});

const settingsContent = {
  labels: {
    en: { title: "Settings", sound: "Sound effects", ambient: "Ambient sound", language: "Language", apply: "Apply settings", saving: "Applying…", saved: "Settings applied.", timeout: "Please try again." },
    zh: { title: "设置", sound: "音效音量", ambient: "环境音音量", language: "语言", apply: "应用设置", saving: "正在应用…", saved: "设置已应用。", timeout: "请重试。" },
  },
  languages: [{ value: "en", label: "English" }, { value: "zh", label: "Chinese" }],
};

test("game requests use the API and preserve the cookie and cancellation contract", async () => {
  const signal = new AbortController().signal;
  const response = { characters: [{ name: "cislo", displayName: "Cislobog Raskolnikova", unlockedAt: "2026-11-20T12:00:00.000Z" }] };
  mock.method(globalThis, "fetch", async (url, options) => {
    assert.equal(url, "/api/game/characters");
    assert.equal(options.credentials, "include");
    assert.equal(options.signal, signal);
    assert.equal(options.headers.Accept, "application/json");
    return Response.json(response);
  });
  assert.deepEqual(await gameRequest("characters", { signal }), response);
});

test("empty lists are valid API responses, not errors or a reason to use fallback records", async () => {
  const responses = { plots: { categories: [] }, collections: { items: [] }, characters: { characters: [] } };
  mock.method(globalThis, "fetch", async (url) => Response.json(responses[url.split("/").pop()]));
  for (const [resource, response] of Object.entries(responses)) {
    assert.deepEqual(await gameRequest(resource), response);
  }
});

test("a static host's HTML fallback and malformed records report an error", async () => {
  mock.method(globalThis, "fetch", async () => new Response("<!doctype html><title>App</title>"));
  await assert.rejects(gameRequest("plots"), /invalid response/);
  globalThis.fetch.mock.mockImplementation(async () => Response.json({ categories: [{ id: "characters", title: "Characters" }] }));
  await assert.rejects(gameRequest("plots"), /invalid response/);
  globalThis.fetch.mock.mockImplementation(async () => Response.json({ items: [{ id: "photo-1", title: "Missing description" }] }));
  await assert.rejects(gameRequest("collections"), /invalid response/);
});

test("invalid progress cannot silently render as collected counts", async () => {
  mock.method(globalThis, "fetch", async () => Response.json({ categories: [{
    id: "objects", title: "Objects", entries: [{ id: "item", title: "Item", total: 1, collected: 2, description: [] }],
  }] }));
  await assert.rejects(gameRequest("plots"), /invalid response/);
});

test("failed HTTP and network requests report failure instead of returning sample content", async () => {
  mock.method(globalThis, "fetch", async () => Response.json({ detail: "Internal failure" }, { status: 503 }));
  await assert.rejects(gameRequest("collections"), /Unable to load/);
  globalThis.fetch.mock.mockImplementation(async () => { throw new TypeError("Failed to fetch"); });
  await assert.rejects(gameRequest("collections"), /Unable to load/);
});

test("account progress errors distinguish login, locked content, and unavailable progress", async () => {
  const responses = [
    [401, /Please log in/],
    [403, /not been unlocked for your account/],
    [503, /Character progress is temporarily unavailable/],
  ];
  mock.method(globalThis, "fetch", async () => Response.json({}, { status: 401 }));
  for (const [status, message] of responses) {
    globalThis.fetch.mock.mockImplementation(async () => Response.json({}, { status }));
    await assert.rejects(gameRequest("characters"), (error) => error.status === status && message.test(error.message));
  }
});

test("cancellation stays distinguishable from a server error", async () => {
  const abort = new DOMException("Aborted", "AbortError");
  mock.method(globalThis, "fetch", async () => { throw abort; });
  await assert.rejects(gameRequest("characters"), (error) => error === abort);
});

test("new game reads validate inventory, settings, and save slots", async () => {
  const responses = {
    inventory: { capacity: 20, items: [{ id: "ancient-coin", name: "Ancient gold coin", type: "Relic", count: 1, description: "A worn coin.", icon: "coin" }] },
    settings: { settings: { soundVolume: 70, ambientVolume: 50, language: "en" }, ...settingsContent },
    saves: { slots: [{ id: "slot-1", save: { chapterTitle: "The Coin", page: 1, savedAt: "2026-11-04T14:30:00.000Z" } }, { id: "slot-2", save: null }] },
  };
  mock.method(globalThis, "fetch", async (url) => Response.json(responses[url.split("/").pop()]));
  for (const [resource, response] of Object.entries(responses)) {
    assert.deepEqual(await gameRequest(resource), response);
  }
  responses.inventory.items[0].icon = "unsupported";
  await assert.rejects(gameRequest("inventory"), /invalid response/);
  responses.settings.settings.ambientVolume = 101;
  await assert.rejects(gameRequest("settings"), /invalid response/);
  responses.saves.slots[0].save.savedAt = "not a date";
  await assert.rejects(gameRequest("saves"), /invalid response/);
});

test("write helpers preserve JSON, cookie, cache, and cancellation contracts", async () => {
  const signal = new AbortController().signal;
  const position = { chapterTitle: "The Coin", page: 4 };
  const settings = { soundVolume: 25, ambientVolume: 50, language: "zh" };
  const slots = [{ id: "slot-3", save: { ...position, savedAt: "2026-11-09T12:00:00.000Z" } }];
  const calls = [];
  mock.method(globalThis, "fetch", async (url, options) => {
    calls.push({ url, options });
    assert.equal(options.signal, signal);
    assert.equal(options.credentials, "include");
    assert.equal(options.cache, "no-store");
    assert.equal(options.headers.Accept, "application/json");
    if (options.body !== undefined) assert.equal(options.headers["Content-Type"], "application/json");
    if (url.endsWith("/load")) return Response.json(position);
    if (url.endsWith("/settings")) return Response.json({ settings, ...settingsContent });
    return Response.json({ slots });
  });
  assert.deepEqual(await saveGame("slot-3", position, { signal }), { slots });
  assert.deepEqual(await loadGame("slot-3", { signal }), position);
  assert.deepEqual(await updateSettings(settings, { signal }), { settings, ...settingsContent });
  assert.deepEqual(calls.map(({ url, options }) => [url, options.method, options.body]), [
    ["/api/game/saves/slot-3", "PUT", JSON.stringify(position)],
    ["/api/game/saves/slot-3/load", "POST", undefined],
    ["/api/game/settings", "PATCH", JSON.stringify(settings)],
  ]);
});

test("gameRequest supports explicit methods and bodies without changing the default GET", async () => {
  const settings = { soundVolume: 20, ambientVolume: 30, language: "en" };
  const methods = [];
  mock.method(globalThis, "fetch", async (_url, options) => {
    methods.push(options.method);
    if (options.method === "PATCH") assert.equal(options.body, JSON.stringify(settings));
    return Response.json({ settings, ...settingsContent });
  });
  await gameRequest("settings");
  await gameRequest("settings", { method: "PATCH", body: settings });
  assert.deepEqual(methods, ["GET", "PATCH"]);
});

test("settings require complete server labels and distinct language choices", async () => {
  const settings = { soundVolume: 70, ambientVolume: 50, language: "en" };
  mock.method(globalThis, "fetch", async () => Response.json({ settings }));
  await assert.rejects(gameRequest("settings"), /invalid response/);
  const response = { settings, ...structuredClone(settingsContent) };
  response.labels.zh.sound = null;
  globalThis.fetch.mock.mockImplementation(async () => Response.json(response));
  await assert.rejects(gameRequest("settings"), /invalid response/);
  response.labels.zh.sound = "音效音量";
  response.languages[1].value = "en";
  await assert.rejects(updateSettings(settings), /invalid response/);
});

test("guest settings defaults use the same validated server response", async () => {
  const data = { settings: { soundVolume: 70, ambientVolume: 50, language: "en" }, ...settingsContent };
  const fetch = mock.method(globalThis, "fetch", async (url) => {
    assert.equal(url, "/api/game/settings/defaults");
    return Response.json(data);
  });
  assert.deepEqual(await gameRequest("settings/defaults"), data);
  fetch.mock.mockImplementation(async () => Response.json({ settings: data.settings }));
  await assert.rejects(gameRequest("settings/defaults"), /invalid response/);
});

test("save helpers report empty, missing, invalid, and failed requests clearly", async () => {
  mock.method(globalThis, "fetch", async () => Response.json({ detail: "empty" }, { status: 409 }));
  await assert.rejects(loadGame("slot-3"), (error) => error.status === 409 && /slot is empty/.test(error.message));
  globalThis.fetch.mock.mockImplementation(async () => Response.json({ detail: "missing" }, { status: 404 }));
  await assert.rejects(loadGame("slot-9"), (error) => error.status === 404 && /could not be found/.test(error.message));
  globalThis.fetch.mock.mockImplementation(async () => Response.json({ detail: "bad" }, { status: 400 }));
  await assert.rejects(updateSettings({}), /values are invalid/);
  globalThis.fetch.mock.mockImplementation(async () => Response.json({}, { status: 503 }));
  await assert.rejects(saveGame("slot-1", { chapterTitle: "The Coin", page: 1 }), /Unable to save your progress/);
  await assert.rejects(saveGame("../auth", {}), /valid save slot/);
});

test("mutation responses are schema checked and cancellation also survives JSON parsing", async () => {
  mock.method(globalThis, "fetch", async () => Response.json({ chapterTitle: "The Coin", page: 0 }));
  await assert.rejects(loadGame("slot-1"), /invalid response/);
  globalThis.fetch.mock.mockImplementation(async () => Response.json({ settings: { volume: 70, darkMode: false } }));
  await assert.rejects(updateSettings({}), /invalid response/);
  const aborted = new DOMException("Aborted", "AbortError");
  globalThis.fetch.mock.mockImplementation(async () => ({ ok: true, json: async () => { throw aborted; } }));
  await assert.rejects(loadGame("slot-1"), (error) => error === aborted);
});
