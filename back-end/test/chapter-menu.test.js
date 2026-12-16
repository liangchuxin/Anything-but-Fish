"use strict";

const { expect } = require("chai");
const request = require("supertest");
const mongoose = require("mongoose");
const { createApp } = require("../src/app");
const { createModels } = require("../src/database");
const { getChapter } = require("../src/data/chapters");
const { readConfig } = require("../src/config");
const { issueSession } = require("../src/security");

const config = readConfig({ MONGODB_URI: "mongodb://localhost/test", JWT_SECRET: "j".repeat(64) });
const user = { id: "0123456789abcdef01234567", _id: "0123456789abcdef01234567", authVersion: 0 };
const chapterPath = "/api/game/chapters/ancient-gold-coin";

function fixture(profile = { chapterProgress: [], inventory: [] }) {
  const reads = [];
  const writes = [];
  const models = {
    User: { findById: () => ({ select: async () => user }) },
    Session: { findOne: async () => ({}) },
    PlayerProfile: {
      db: { readyState: 1 },
      findOne(filter) {
        reads.push(filter);
        return { lean: async () => profile };
      },
      findOneAndUpdate(filter, update, options) {
        writes.push(filter);
        expect(Object.keys(update)).to.deep.equal(["$setOnInsert"]);
        expect(options).to.include({ upsert: true, timestamps: false });
        if (!profile) profile = structuredClone(update.$setOnInsert);
        return { lean: async () => profile };
      },
    },
  };
  return {
    get profile() { return profile; }, reads, writes, client: request(createApp({ config, models })),
    cookie: `${config.cookieName}=${issueSession(user, config).token}`,
  };
}

describe("Chapter menu", () => {
  it("reads unlocked chapters and inventory without creating the missing profile", async () => {
    const state = fixture(null);
    const { client, cookie, reads } = state;
    await client.get("/api/game/chapters").expect(401);
    expect(reads).to.have.length(0);
    expect(state.profile).to.equal(null);
    const menu = await client.get("/api/game/chapters?userId=another-player").set("Cookie", cookie).expect(200);
    expect(menu.body).to.deep.equal({
      chapters: [{ id: "ancient-gold-coin", title: "An Ancient Gold Coin", entryId: null, furthestEntryId: null, completedAt: null }],
      continue: { chapterId: "ancient-gold-coin", entryId: 1001 },
    });
    await client.get(`${chapterPath}/progress`).set("Cookie", cookie).expect(200, {
      chapterId: "ancient-gold-coin", entryId: null, furthestEntryId: null, completedAt: null,
    });
    await client.get("/api/game/inventory").set("Cookie", cookie).expect(200, { capacity: 20, items: [] });
    await client.get("/api/game/chapters/the-white-bench/progress").set("Cookie", cookie).expect(403);
    expect(state.profile).to.equal(null);
    expect(state.writes).to.have.length(0);
    expect(reads).to.have.length(4);
    for (const filter of reads) expect(filter).to.deep.equal({ userId: user._id });
  });

  it("continues older profiles without a bookmark from the furthest entry of the latest unlocked chapter", async () => {
    const { profile, client, cookie, writes } = fixture();
    const first = { chapterId: "ancient-gold-coin", lastEntryId: 1001, furthestEntryId: 1004, completedAt: null };
    const completedFirst = { ...first, furthestEntryId: 1047, completedAt: "2026-12-01T00:00:00.000Z" };
    const second = { chapterId: "the-white-bench", lastEntryId: 2001, furthestEntryId: 2004, completedAt: null };
    const lastEntry = getChapter(second.chapterId).entryIds.at(-1);
    for (const [progress, target] of [
      [[first], { chapterId: first.chapterId, entryId: 1004 }],
      [[completedFirst], { chapterId: second.chapterId, entryId: 2001 }],
      [[completedFirst, second], { chapterId: second.chapterId, entryId: 2004 }],
      [[completedFirst, { ...second, furthestEntryId: lastEntry, completedAt: completedFirst.completedAt }], { chapterId: second.chapterId, entryId: lastEntry }],
    ]) {
      profile.chapterProgress = progress;
      const before = structuredClone(profile);
      const menu = await client.get("/api/game/chapters").set("Cookie", cookie).expect(200);
      expect(menu.body.continue).to.deep.equal(target);
      expect(menu.body.chapters.map((chapter) => chapter.id)).to.deep.equal(
        progress[0].completedAt ? [first.chapterId, second.chapterId] : [first.chapterId],
      );
      await client.get(`${chapterPath}/progress`).set("Cookie", cookie).expect(200);
      await client.get("/api/game/inventory").set("Cookie", cookie).expect(200);
      expect(writes).to.have.length(0);
      expect(profile).to.deep.equal(before);
    }
  });

  const firstId = "ancient-gold-coin";
  const secondId = "the-white-bench";
  const partial = { chapterId: firstId, lastEntryId: 1002, furthestEntryId: 1005, completedAt: null };
  const finished = { chapterId: firstId, lastEntryId: 1004, furthestEntryId: getChapter(firstId).entryIds.at(-1),
    completedAt: "2026-12-01T00:00:00.000Z" };
  const second = { chapterId: secondId, lastEntryId: 2041, furthestEntryId: 2002, completedAt: null };

  for (const [scenario, resumeChapterId, chapterProgress, chapterId, entryId] of [
    ["reopens the first chapter after unlocking the second", firstId, [finished, second], firstId, 1004],
    ["resumes an earlier page without changing the furthest entry", firstId, [partial], firstId, 1002],
    ["respects the reading order of nonsequential IDs", secondId, [finished, second], secondId, 2041],
    ["ignores a bookmark in a locked chapter", secondId, [partial, second], firstId, 1005],
    ["rejects a bookmark past the furthest reached page", secondId,
      [finished, { ...second, lastEntryId: 2002, furthestEntryId: 2041 }], secondId, 2041],
    ["falls back to the latest unlocked chapter for an invalid bookmark", firstId,
      [{ ...finished, lastEntryId: 9999 }, second], secondId, 2002],
    ["uses the first page when the furthest entry is invalid", secondId,
      [finished, { ...second, furthestEntryId: 9999 }], secondId, 2001],
    ["opens the next chapter when completion clears the bookmark", null, [finished], secondId, 2001],
  ]) {
    it(scenario, async () => {
      const profile = { resumeChapterId, chapterProgress: structuredClone(chapterProgress), inventory: [] };
      const { client, cookie, writes } = fixture(profile);
      const { body } = await client.get("/api/game/chapters").set("Cookie", cookie).expect(200);
      expect(body.continue).to.deep.equal({ chapterId, entryId });
      expect(body.chapters.map(({ id }) => id)).to.deep.equal(chapterProgress[0].completedAt ? [firstId, secondId] : [firstId]);
      for (const [index, summary] of body.chapters.entries()) {
        const saved = chapterProgress[index];
        expect(summary).to.include({ entryId: saved?.lastEntryId ?? null,
          furthestEntryId: saved?.furthestEntryId ?? null, completedAt: saved?.completedAt ?? null });
      }
      expect(profile).to.deep.equal({ resumeChapterId, chapterProgress, inventory: [] });
      expect(writes).to.have.length(0);
    });
  }

  it("preserves retired story records without inheriting their progress, archive or saves", async () => {
    const connection = mongoose.createConnection();
    try {
      const { PlayerProfile } = createModels(connection);
      const completedAt = "2026-12-01T00:00:00.000Z";
      const profile = { userId: user.id, inventory: [], chapterProgress: [
        { chapterId: "ancient-gold-coin", lastEntryId: 1047, furthestEntryId: 1047, completedAt },
        { chapterId: "the-quiet-shore", lastEntryId: 2006, furthestEntryId: 2006, completedAt },
      ], saveSlots: [{ id: "slot-1", chapterId: "the-quiet-shore", entryId: 2006, savedAt: completedAt }] };
      await new PlayerProfile(profile).validate();
      const { client, cookie } = fixture(profile);
      const before = structuredClone(profile);
      const menu = await client.get("/api/game/chapters").set("Cookie", cookie).expect(200);
      expect(menu.body.chapters.map((entry) => entry.id)).to.deep.equal(["ancient-gold-coin", "the-white-bench"]);
      expect(menu.body.continue).to.deep.equal({ chapterId: "the-white-bench", entryId: 2001 });
      await client.get("/api/game/chapters/the-white-bench/progress").set("Cookie", cookie).expect(200, {
        chapterId: "the-white-bench", entryId: null, furthestEntryId: null, completedAt: null,
      });
      const archive = await client.get("/api/game/plots").set("Cookie", cookie).expect(200);
      expect(archive.body.categories.find((entry) => entry.id === "chapters").entries.map((entry) => entry.id)).to.deep.equal(["ancient-gold-coin"]);
      const saves = await client.get("/api/game/saves").set("Cookie", cookie).expect(200);
      expect(saves.body.slots.every((slot) => slot.save === null)).to.equal(true);
      await client.post("/api/game/saves/slot-1/load").set("Cookie", cookie).expect(409);
      expect(profile).to.deep.equal(before);
    } finally { await connection.close(); }
  });
});
