import assert from "node:assert/strict";
import { test } from "node:test";
import { retirePreviewWorker } from "../src/lib/retire-preview-worker.js";

const preview = { scriptURL: "https://game.example/mockServiceWorker.js" };
const unrelated = { scriptURL: "https://game.example/offline.js" };

test("normal visits need no reload and leave other workers registered", async () => {
  assert.equal(await retirePreviewWorker(undefined), false);
  const serviceWorker = { controller: unrelated, getRegistrations: async () => [{
    active: unrelated, unregister() { assert.fail("Unrelated worker must remain registered"); },
  }] };
  assert.equal(await retirePreviewWorker(serviceWorker), false);
});

test("unregisters the old controlling worker and reloads only once", async () => {
  let registered = true;
  const serviceWorker = { controller: preview, getRegistrations: async () => registered ? [{
    active: preview, async unregister() { registered = false; return true; },
  }] : [] };
  assert.equal(await retirePreviewWorker(serviceWorker), true);
  assert.equal(await retirePreviewWorker(serviceWorker), false);
});

test("removes waiting or installing preview workers without reloading an uncontrolled page", async () => {
  for (const state of ["waiting", "installing"]) {
    let removed = false;
    assert.equal(await retirePreviewWorker({ controller: null, getRegistrations: async () => [{
      [state]: preview, async unregister() { removed = true; return true; },
    }] }), false);
    assert.equal(removed, true);
  }
});

test("does not request a reload when removing a registration fails", async () => {
  assert.equal(await retirePreviewWorker({ controller: preview, getRegistrations: async () => [{
    active: preview, async unregister() { return false; },
  }] }), false);
  await assert.rejects(retirePreviewWorker({ getRegistrations: async () => { throw new Error("Unavailable"); } }), /Unavailable/);
});
