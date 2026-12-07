"use strict";
const { expect } = require("chai");
const request = require("supertest");
const express = require("express");
const router = require("../src/routes/preferences");
const { HttpError } = require("../src/routes/auth");
const { readSettings, writeSettings, listSaves, writeSave, loadSave } = require("../src/services/preferences");
const { createApp } = require("../src/app");
const { connectDatabase } = require("../src/database");
const { issueSession, dummyPasswordHash } = require("../src/security");
const { openTestDatabase, clearTestDatabase, closeTestDatabase } = require("./database");
const query = (value) => ({ lean: async () => value });
const settings = { soundVolume: 30, ambientVolume: 50, language: "en" };
const position = { chapterTitle: "An Ancient Gold Coin", page: 1 };
const profile = { _id: "profile", gameRevision: 0, chapterProgress: [], characterProgress: [], storyUnlocks: [], inventory: [], rewardClaims: [] };
async function status(promise, expected) {
  try { await promise; expect.fail("Expected rejection"); } catch (error) { expect(error.status).to.equal(expected); }
}
function modelsFor() {
  const record = { slotId: "slot-1", chapterId: "ancient-gold-coin", entryId: 1001, updatedAt: new Date() };
  return {
    PlayerSettings: { findOne: () => query(null), findOneAndUpdate: (_filter, update) => query(update.$set) },
    SaveSlot: { find: () => query([record]), findOne: () => query(record), findOneAndUpdate: async () => ({}) },
    PlayerProfile: { findOneAndUpdate: () => query(profile) },
  };
}
describe("Settings and save-slot validation and account ownership", () => {
  it("keeps defaults and validates volume/language before any write, including creation races", async () => {
    const models = modelsFor();
    expect((await readSettings(models, "reader")).settings).to.deep.equal({ soundVolume: 70, ambientVolume: 50, language: "en" });
    for (const data of [{ ...settings, soundVolume: -1 }, { ...settings, ambientVolume: 1.5 }, { ...settings, language: "bad" }]) {
      await status(writeSettings(models, "reader", data), 400);
    }
    expect(await writeSettings(models, "reader", settings)).to.deep.equal({ settings });
    let calls = 0;
    models.PlayerSettings.findOneAndUpdate = (filter, update) => {
      expect(filter).to.deep.equal({ userId: "reader" });
      if (++calls === 1) throw Object.assign(new Error(), { code: 11000 });
      return query(update.$set);
    };
    expect(await writeSettings(models, "reader", settings)).to.deep.equal({ settings });
    expect(calls).to.equal(2);
    models.PlayerSettings.findOneAndUpdate = () => { throw new Error("offline"); };
    try { await writeSettings(models, "reader", settings); expect.fail(); } catch (error) { expect(error.message).to.equal("offline"); }
  });
  it("stores canonical story entries and prevents saving or loading unread entries", async () => {
    const models = modelsFor();
    models.SaveSlot.find = (filter) => { expect(filter).to.deep.equal({ userId: "reader" }); return query([]); };
    expect((await listSaves(models, "reader")).slots).to.deep.equal([1, 2, 3].map((number) => ({ id: `slot-${number}`, save: null })));
    await status(writeSave(models, "reader", profile, "unknown", position), 404);
    for (const data of [{ ...position, page: 0 }, { ...position, page: 10000 }, { ...position, chapterTitle: "forged" }]) {
      await status(writeSave(models, "reader", profile, "slot-1", data), 400);
    }
    await status(writeSave(models, "reader", profile, "slot-1", { ...position, page: 3 }), 409);
    let attempts = 0;
    models.SaveSlot.findOneAndUpdate = (filter, update) => {
      expect(filter).to.deep.equal({ userId: "reader", slotId: "slot-1" });
      expect(update.$set).to.deep.equal({ chapterId: "ancient-gold-coin", entryId: 1001 });
      if (++attempts === 1) throw Object.assign(new Error(), { code: 11000 });
    };
    await writeSave(models, "reader", profile, "slot-1", position);
    expect(attempts).to.equal(2);
    expect(await loadSave(models, "reader", "slot-1")).to.deep.equal(position);
    models.SaveSlot.findOne = () => query(null);
    await status(loadSave(models, "reader", "slot-1"), 409);
    models.SaveSlot.findOne = () => query({ chapterId: "unknown", entryId: 1001 });
    await status(loadSave(models, "reader", "slot-1"), 409);
  });
  it("keeps mutation response formats, rejects injected identities, and supports CORS writes", async () => {
    const app = express();
    app.locals.models = modelsFor();
    app.use((req, res, next) => { req.user = { id: "reader" }; res.locals.playerProfile = profile; next(); });
    app.use("/api/game", router);
    app.use((error, _req, res, _next) => res.status(error instanceof HttpError ? error.status : 500).json({ detail: error.message }));
    await request(app).get("/api/game/settings").expect(200);
    await request(app).patch("/api/game/settings").send(settings).expect(200, { settings });
    await request(app).patch("/api/game/settings").send({ ...settings, userId: "someone" }).expect(400);
    await request(app).patch("/api/game/settings").type("form").send(settings).expect(415);
    await request(app).get("/api/game/saves").expect(200);
    await request(app).put("/api/game/saves/slot-1").send(position).expect(200);
    await request(app).post("/api/game/saves/slot-1/load").expect(200, position);
    await request(createApp()).get("/api/game/settings").expect(503);
  });
});

describe("Atlas settings and save-slot persistence", function () {
  let database, config, models, app;
  before(async function () {
    database = await openTestDatabase("preferences", { JWT_SECRET: "p".repeat(64), COOKIE_SECRET: "s".repeat(64) });
    if (!database) return this.skip();
    ({ config, models } = database);
    app = createApp({ config, models });
  });
  afterEach(async () => clearTestDatabase(database));
  after(async () => closeTestDatabase(database));
  async function player(email) {
    const user = await models.User.create({ email, passwordHash: dummyPasswordHash });
    const session = issueSession(user, config);
    await models.Session.create({ userId: user._id, tokenHash: session.tokenHash, expiresAt: session.expiresAt });
    return `${config.cookieName}=${session.token}`;
  }
  it("restores settings and saves after rebuilding the app and reconnecting, isolating accounts", async () => {
    const first = await player("first@example.com"), second = await player("second@example.com");
    await request(app).get("/api/game/settings").expect(401);
    await request(app).patch("/api/game/settings").set("Cookie", first).send(settings).expect(200, { settings });
    await request(app).put("/api/game/saves/slot-1").set("Cookie", first).send(position).expect(200);
    const reopened = await connectDatabase(config);
    try {
      const rebuilt = createApp({ config, models: reopened.models });
      await request(rebuilt).get("/api/game/settings").set("Cookie", first).expect(200, { settings });
      await request(rebuilt).get("/api/game/settings").set("Cookie", second).expect(200, { settings: { soundVolume: 70, ambientVolume: 50, language: "en" } });
      await request(rebuilt).post("/api/game/saves/slot-1/load").set("Cookie", first).expect(200, position);
      await request(rebuilt).post("/api/game/saves/slot-1/load").set("Cookie", second).expect(409);
      await request(rebuilt).put("/api/game/saves/slot-2").set("Cookie", second).send({ ...position, page: 47 }).expect(409);
    } finally { await reopened.connection.close(); }
  });
});
