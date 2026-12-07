"use strict";
const { expect } = require("chai");
const request = require("supertest");
const express = require("express");
const { createSettingsRouter } = require("../src/routes/settings");
const savesRouter = require("../src/routes/saves");
const { HttpError } = require("../src/routes/auth");
const { defaultSettings, labels, languages } = require("../src/data/settings");
const { updatePlayerProfile } = require("../src/services/playerProfiles");
const { createApp } = require("../src/app");
const { connectDatabase } = require("../src/database");
const { issueSession, dummyPasswordHash } = require("../src/security");
const { openTestDatabase, clearTestDatabase, closeTestDatabase } = require("./database");
const query = (value) => ({ lean: async () => value });
const settings = { soundVolume: 30, ambientVolume: 50, language: "en" };
const position = { chapterTitle: "An Ancient Gold Coin", page: 1 };
const settingsResponse = (settings) => ({ settings, labels, languages });

function fixture() {
  const profile = { _id: "profile", userId: "reader", gameRevision: 0,
    chapterProgress: [{ chapterId: "ancient-gold-coin", lastEntryId: 1001, furthestEntryId: 1001 }],
    characterProgress: [], storyUnlocks: [], inventory: [], rewardClaims: [], saveSlots: [] };
  const writes = [];
  const models = { PlayerProfile: { findOneAndUpdate(filter, update) {
    if (update.$setOnInsert) {
      expect(filter).to.deep.equal({ userId: "reader" });
      return query(structuredClone(profile));
    }
    writes.push({ filter, update });
    Object.assign(profile, structuredClone(update.$set));
    profile.gameRevision += update.$inc?.gameRevision ?? 0;
    return query(structuredClone(profile));
  } } };
  const app = express();
  app.locals.models = models;
  app.use((req, res, next) => { req.user = { id: "reader" }; res.locals.playerProfile = structuredClone(profile); next(); });
  app.use("/api/game/settings", createSettingsRouter());
  app.use("/api/game/saves", savesRouter);
  app.use((error, _req, res, _next) => res.status(error instanceof HttpError ? error.status : 500).json({ detail: error.message }));
  return { app, models, profile, writes };
}

describe("Settings and save-slot validation and account ownership", () => {
  it("serves public settings defaults without granting guest access to account settings", async () => {
    await request(createApp()).get("/api/game/settings/defaults").expect(200, settingsResponse(defaultSettings));
    const app = createApp({ models: { PlayerProfile: { db: { readyState: 1 } } } });
    await request(app).get("/api/game/settings/defaults").expect(200, settingsResponse(defaultSettings));
    await request(app).get("/api/game/settings").expect(401);
    await request(app).patch("/api/game/settings").send(settings).expect(401);
  });

  it("returns labels and stores validated settings in the account profile", async () => {
    const { app, profile, writes } = fixture();
    await request(app).get("/api/game/settings").expect(200, settingsResponse(defaultSettings));
    await request(app).patch("/api/game/settings").send(settings).expect(200, settingsResponse(settings));
    expect(writes[0].filter).to.deep.equal({ userId: "reader" });
    expect(profile.settings).to.deep.equal(settings);
    for (const data of [{ ...settings, soundVolume: -1 }, { ...settings, ambientVolume: 101 },
      { ...settings, soundVolume: 1.5 }, { ...settings, language: "bad" }, { ...settings, userId: "someone" }]) {
      await request(app).patch("/api/game/settings").send(data).expect(400);
    }
    await request(app).patch("/api/game/settings").type("form").send(settings).expect(415);
    expect(writes).to.have.length(1);
    await request(app).get("/api/game/settings").expect(200, settingsResponse(settings));
  });

  it("saves canonical entries through the profile updater and preserves slots on other game updates", async () => {
    const { app, models, profile, writes } = fixture();
    const empty = { slots: [1, 2, 3].map((number) => ({ id: `slot-${number}`, save: null })) };
    await request(app).get("/api/game/saves").expect(200, empty);
    const { body } = await request(app).put("/api/game/saves/slot-1").send(position).expect(200);
    expect(body.slots[0].save).to.include(position);
    expect(profile.saveSlots[0]).to.include({ id: "slot-1", chapterId: "ancient-gold-coin", entryId: 1001 });
    expect(profile.gameRevision).to.equal(1);
    const saved = structuredClone(profile.saveSlots);
    await updatePlayerProfile(models, "reader", (draft) => { draft.storyUnlocks.push({ factId: "known-fact" }); });
    expect(profile.saveSlots).to.deep.equal(saved);
    const beforeLoad = structuredClone(profile);
    const writeCount = writes.length;
    await request(app).post("/api/game/saves/slot-1/load").expect(200, position);
    expect(profile).to.deep.equal(beforeLoad);
    expect(writes).to.have.length(writeCount);
    await request(app).put("/api/game/saves/slot-1").send(position).expect(200);
    expect(profile.saveSlots).to.have.length(1);
  });

  it("rejects unread entries, invalid slots and injected fields without creating saves", async () => {
    const { app, profile, writes } = fixture();
    await request(app).put("/api/game/saves/unknown").send(position).expect(404);
    for (const data of [{ ...position, page: 0 }, { ...position, page: 10000 },
      { ...position, chapterTitle: "forged" }, { ...position, userId: "someone" }]) {
      await request(app).put("/api/game/saves/slot-1").send(data).expect(400);
    }
    await request(app).put("/api/game/saves/slot-1").send({ ...position, page: 3 }).expect(403);
    await request(app).post("/api/game/saves/slot-1/load").expect(409);
    expect(writes).to.have.length(0);
    profile.saveSlots.push({ id: "slot-1", chapterId: "unknown", entryId: 1001, savedAt: new Date() });
    expect((await request(app).get("/api/game/saves").expect(200)).body.slots.every((slot) => slot.save === null)).to.equal(true);
    await request(app).post("/api/game/saves/slot-1/load").expect(409);
    profile.saveSlots[0].chapterId = "ancient-gold-coin";
    profile.chapterProgress = [];
    await request(app).post("/api/game/saves/slot-1/load").expect(403);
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
    await request(app).patch("/api/game/settings").set("Cookie", first).send(settings).expect(200, settingsResponse(settings));
    await request(app).post("/api/game/chapters/ancient-gold-coin/progress")
      .set("Cookie", first).send({ entryId: 1001 }).expect(200);
    await request(app).put("/api/game/saves/slot-1").set("Cookie", first).send(position).expect(200);
    const user = await models.User.findOne({ email: "first@example.com" });
    const stored = await models.PlayerProfile.findOne({ userId: user._id }).lean();
    expect(stored.settings).to.deep.equal(settings);
    expect(stored.saveSlots[0]).to.include({ id: "slot-1", chapterId: "ancient-gold-coin", entryId: 1001 });
    const reopened = await connectDatabase(config);
    try {
      const rebuilt = createApp({ config, models: reopened.models });
      await request(rebuilt).get("/api/game/settings").set("Cookie", first).expect(200, settingsResponse(settings));
      await request(rebuilt).get("/api/game/settings").set("Cookie", second).expect(200, settingsResponse(defaultSettings));
      await request(rebuilt).post("/api/game/saves/slot-1/load").set("Cookie", first).expect(200, position);
      await request(rebuilt).post("/api/game/saves/slot-1/load").set("Cookie", second).expect(409);
      await request(rebuilt).put("/api/game/saves/slot-2").set("Cookie", second).send({ ...position, page: 47 }).expect(403);
    } finally { await reopened.connection.close(); }
  });
});
