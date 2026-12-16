import assert from "node:assert/strict";
import { test } from "node:test";
import { readGuestGuide, writeGuestGuide } from "../src/lib/guest-guides.js";

const week = 7 * 24 * 60 * 60 * 1000;
const storyKey = "abf_guest_guide_storyGuideSeen";
const menuKey = "abf_guest_guide_mainMenuGuideSeen";
function memoryStorage() {
  const values = new Map();
  return {
    getItem: (key) => values.get(key) ?? null,
    setItem: (key, value) => values.set(key, value),
    removeItem: (key) => values.delete(key),
  };
}

test("guest guides remember each dismissal independently without touching settings", () => {
  const storage = memoryStorage();
  storage.setItem("abf_guest_settings", "existing settings");
  assert.equal(readGuestGuide("storyGuideSeen", { storage, now: 0 }), false);
  assert.equal(writeGuestGuide("storyGuideSeen", { storage, now: 10 }), true);
  assert.equal(readGuestGuide("storyGuideSeen", { storage, now: 20 }), true);
  assert.equal(readGuestGuide("mainMenuGuideSeen", { storage, now: 20 }), false);
  assert.equal(writeGuestGuide("mainMenuGuideSeen", { storage, now: 30 }), true);
  assert.equal(readGuestGuide("collectionsGuideSeen", { storage, now: 30 }), false);
  assert.equal(writeGuestGuide("collectionsGuideSeen", { storage, now: 40 }), true);
  assert.equal(readGuestGuide("collectionsGuideSeen", { storage, now: 50 }), true);
  assert.deepEqual(JSON.parse(storage.getItem(storyKey)), { seen: true, expiresAt: week + 10 });
  assert.deepEqual(JSON.parse(storage.getItem(menuKey)), { seen: true, expiresAt: week + 30 });
  assert.equal(storage.getItem("abf_guest_settings"), "existing settings");
});

test("reading does not renew the seven-day lifetime, but another dismissal does", () => {
  const storage = memoryStorage();
  writeGuestGuide("storyGuideSeen", { storage, now: 10 });
  assert.equal(readGuestGuide("storyGuideSeen", { storage, now: week }), true);
  assert.equal(JSON.parse(storage.getItem(storyKey)).expiresAt, week + 10);
  writeGuestGuide("storyGuideSeen", { storage, now: week });
  assert.equal(readGuestGuide("storyGuideSeen", { storage, now: week + 10 }), true);
  assert.equal(readGuestGuide("storyGuideSeen", { storage, now: week * 2 }), false);
  assert.equal(storage.getItem(storyKey), null);
});

test("invalid records and unavailable browser storage safely fall back to unseen", () => {
  const storage = memoryStorage();
  for (const raw of ["{", "null", "[]", "{}", '{"seen":"true","expiresAt":999}', '{"seen":true,"expiresAt":"999"}']) {
    storage.setItem(storyKey, raw);
    assert.equal(readGuestGuide("storyGuideSeen", { storage, now: 0 }), false);
    assert.equal(storage.getItem(storyKey), null);
  }
  assert.equal(writeGuestGuide("unknown", { storage }), false);
  assert.equal(readGuestGuide("unknown", { storage }), false);
  const denied = () => { throw new Error("Storage unavailable"); };
  const blocked = { getItem: denied, setItem: denied, removeItem: denied };
  assert.equal(readGuestGuide("storyGuideSeen", { storage: blocked }), false);
  assert.equal(writeGuestGuide("storyGuideSeen", { storage: blocked }), false);
  const original = Object.getOwnPropertyDescriptor(globalThis, "localStorage");
  Object.defineProperty(globalThis, "localStorage", { configurable: true, get: denied });
  try {
    assert.equal(readGuestGuide("storyGuideSeen"), false);
    assert.equal(writeGuestGuide("storyGuideSeen"), false);
  } finally {
    if (original) Object.defineProperty(globalThis, "localStorage", original);
    else delete globalThis.localStorage;
  }
});
