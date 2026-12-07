import assert from "node:assert/strict";
import { test } from "node:test";
import { readGuestSettings, writeGuestSettings } from "../src/settings/guest-settings.js";

const key = "abf_guest_settings";
const week = 7 * 24 * 60 * 60 * 1000;
const settings = { soundVolume: 0, ambientVolume: 100, language: "zh" };
function memoryStorage() {
  const values = new Map();
  return {
    getItem: (name) => values.get(name) ?? null,
    setItem: (name, value) => values.set(name, value),
    removeItem: (name) => values.delete(name),
  };
}

test("guest settings retain only preferences and expire seven days after the latest Apply", () => {
  const storage = memoryStorage();
  assert.equal(readGuestSettings({ storage, now: 0 }), null);
  assert.equal(writeGuestSettings({ ...settings, accountId: "ignored" }, { storage, now: 10 }), true);
  assert.deepEqual(JSON.parse(storage.getItem(key)), { settings, expiresAt: 10 + week });
  assert.deepEqual(readGuestSettings({ storage, now: week }), settings);
  assert.equal(JSON.parse(storage.getItem(key)).expiresAt, 10 + week);
  assert.equal(writeGuestSettings(settings, { storage, now: week }), true);
  assert.deepEqual(readGuestSettings({ storage, now: week + 10 }), settings);
  assert.equal(readGuestSettings({ storage, now: 2 * week }), null);
  assert.equal(storage.getItem(key), null);
});

test("malformed, expired, or invalid cached settings are discarded", () => {
  const storage = memoryStorage();
  const invalidValues = [null, {}, [], { ...settings, soundVolume: -1 },
    { ...settings, ambientVolume: 101 }, { ...settings, soundVolume: 1.5 },
    { ...settings, ambientVolume: "50" }, { ...settings, language: "fr" }];
  const invalidRecords = ["{", "null", "[]", JSON.stringify({ settings, expiresAt: "999" }),
    ...invalidValues.map((value) => JSON.stringify({ settings: value, expiresAt: 999 }))];
  for (const record of invalidRecords) {
    storage.setItem(key, record);
    assert.equal(readGuestSettings({ storage, now: 0 }), null);
    assert.equal(storage.getItem(key), null);
  }
  for (const value of invalidValues) {
    assert.equal(writeGuestSettings(value, { storage, now: 0 }), false);
    assert.equal(storage.getItem(key), null);
  }
});

test("blocked storage, write failures, and failed cleanup never throw", () => {
  const denied = () => { throw new Error("Storage unavailable"); };
  const storage = { getItem: denied, setItem: denied, removeItem: denied };
  assert.equal(readGuestSettings({ storage }), null);
  assert.equal(writeGuestSettings(settings, { storage }), false);
  assert.equal(readGuestSettings({ storage: { ...storage, getItem: () => "{" } }), null);
  const original = Object.getOwnPropertyDescriptor(globalThis, "localStorage");
  Object.defineProperty(globalThis, "localStorage", { configurable: true, get: denied });
  try {
    assert.equal(readGuestSettings(), null);
    assert.equal(writeGuestSettings(settings), false);
  } finally {
    if (original) Object.defineProperty(globalThis, "localStorage", original);
    else delete globalThis.localStorage;
  }
});
