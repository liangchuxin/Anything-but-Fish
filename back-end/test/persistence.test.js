"use strict";
const { expect } = require("chai");
const { mock } = require("node:test");
const mongoose = require("mongoose");
const { createModels, connectDatabase } = require("../src/database.js");
const { loadConversation, sendConversationMessage, MAX_STORED_MESSAGES } = require("../src/services/conversations.js");

const player = { ownerKey: "guest:opaque-hash", expiresAt: new Date(Date.now() + 60000) };
const query = (value) => ({ sort() { return this; }, limit() { return this; }, lean: async () => value });
async function fails(promise, status) {
  try { await promise; expect.fail("Expected rejection"); }
  catch (error) { expect(error.status).to.equal(status); }
}

function storage({ locked = true, committed = true, recent = [], failInsert = false, duplicate = false, offline = false } = {}) {
  const conversation = { _id: "conversation", nextSequence: MAX_STORED_MESSAGES, expiresAt: player.expiresAt };
  const writes = [];
  const session = { transaction: true };
  let inserts = 0, transactions = 0, unlocked = 0;
  const models = { Conversation: {
    findOneAndUpdate(filter, update) {
      if (offline) throw new Error("offline");
      if (update.$setOnInsert && duplicate) throw Object.assign(new Error(), { code: 11000 });
      return query(update.$setOnInsert || locked ? conversation : null);
    },
    findOne: () => query(conversation),
    async updateOne(filter, update, options) {
      if (options) {
        expect(filter.lockToken).to.be.a("string");
        expect(filter.lockExpiresAt.$gt).to.be.instanceOf(Date);
        expect(options.session).to.equal(session);
        return { modifiedCount: committed ? 1 : 0 };
      }
      unlocked += 1;
    },
    db: { async transaction(fn, options) {
      transactions += 1;
      expect(options.writeConcern.w).to.equal("majority");
      await fn(session);
    } },
  }, ChatMessage: {
    find(filter) {
      expect(filter.conversationId).to.equal(conversation._id);
      expect(filter.$or[1].expiresAt.$gt).to.be.instanceOf(Date);
      return query(recent);
    },
    async create(messages, options) {
      inserts += 1;
      expect(options.session).to.equal(session);
      if (failInsert) throw new Error("write failed");
      writes.push(...messages);
    },
    async deleteMany(filter, options) {
      expect(options.session).to.equal(session);
      expect(filter).to.deep.equal({ conversationId: "conversation", sequence: { $lt: 2 } });
    },
  } };
  return { models, writes, stats: () => ({ inserts, transactions, unlocked }) };
}

describe("Conversation transactional boundaries", () => {
  it("commits a complete turn with guest expiry and prunes to a bounded sequence range", async () => {
    const recent = [{ role: "assistant", content: "Old reply" }, { role: "user", content: "Old question" }];
    const db = storage({ recent, duplicate: true });
    const result = await sendConversationMessage(db.models, player, "cislo", "New question", { unlockedFacts: [] }, async (input) => {
      expect(input.history.map((item) => item.content)).to.deep.equal(["Old question", "Old reply"]);
      expect(input.trustedContext.unlockedFacts).to.deep.equal([]);
      return " New reply ";
    });
    expect(result).to.equal("New reply");
    expect(db.writes.map((item) => [item.role, item.sequence, item.content])).to.deep.equal([
      ["user", 1000, "New question"], ["assistant", 1001, "New reply"],
    ]);
    expect(db.writes.every((item) => item.expiresAt === player.expiresAt)).to.equal(true);
    expect(db.stats()).to.deep.equal({ inserts: 1, transactions: 1, unlocked: 1 });
  });

  it("does not write a partial turn on upstream failures and always releases its lease", async () => {
    for (const reply of [null, "", " ", "x".repeat(4001), new Error("upstream")]) {
      const db = storage();
      try {
        await sendConversationMessage(db.models, player, "cislo", "Hello", {}, async () => {
          if (reply instanceof Error) throw reply;
          return reply;
        });
        expect.fail();
      } catch (error) { expect(error.status === 502 || error.message === "upstream").to.equal(true); }
      expect(db.stats()).to.deep.equal({ inserts: 0, transactions: 0, unlocked: 1 });
    }
  });

  it("rejects active leases and fences a late worker before it can insert messages", async () => {
    const active = storage({ locked: false });
    await fails(sendConversationMessage(active.models, player, "cislo", "Hi", {}, async () => { expect.fail(); }), 409);
    expect(active.stats()).to.deep.equal({ inserts: 0, transactions: 0, unlocked: 0 });
    const stale = storage({ committed: false });
    await fails(sendConversationMessage(stale.models, player, "cislo", "Hi", {}, async () => "Reply"), 409);
    expect(stale.stats()).to.deep.equal({ inserts: 0, transactions: 1, unlocked: 1 });
  });

  it("propagates transaction failures and database outages rather than returning unsaved replies", async () => {
    for (const options of [{ failInsert: true }, { offline: true }]) {
      const db = storage(options);
      try { await sendConversationMessage(db.models, player, "cislo", "Hi", {}, async () => "Reply"); expect.fail(); }
      catch (error) { expect(error.message).to.equal(options.offline ? "offline" : "write failed"); }
      expect(db.writes).to.deep.equal([]);
      expect(db.stats().unlocked).to.equal(options.offline ? 0 : 1);
    }
  });

  it("hides expired conversations and messages and paginates without changing identity", async () => {
    const missing = { Conversation: { findOne: (filter) => {
      expect(filter.ownerKey).to.equal(player.ownerKey);
      expect(filter.$or[1].expiresAt.$gt).to.be.instanceOf(Date);
      return query(null);
    } } };
    expect(await loadConversation(missing, player, "cislo")).to.deep.equal({ messages: [], hasMore: false, nextBefore: null });
    const messages = Array.from({ length: 101 }, (_, i) => ({ role: i % 2 ? "user" : "assistant", content: "Hello", sequence: 200 - i }));
    const models = { Conversation: { findOne: () => query({ _id: "conversation" }) }, ChatMessage: { find: (filter) => {
      expect(filter.sequence).to.deep.equal({ $lt: 201 });
      return query(messages);
    } } };
    const page = await loadConversation(models, player, "cislo", 201);
    expect(page.messages).to.have.length(100);
    expect(page.messages[0].sequence).to.equal(101);
    expect(page.nextBefore).to.equal(101);
    expect(page.hasMore).to.equal(true);
    models.ChatMessage.find = () => query([]);
    expect((await loadConversation(models, player, "cislo")).hasMore).to.equal(false);
  });
});

describe("Mongoose schema and connection safeguards", () => {
  afterEach(() => mock.restoreAll());
  it("defines identity/message uniqueness, TTL indexes, and stored message validation", async () => {
    const connection = mongoose.createConnection();
    try {
      const models = createModels(connection);
      for (const name of ["GuestProfile", "Conversation", "ChatMessage", "ChatRateBucket", "Session", "PasswordResetToken"]) {
        expect(models[name].schema.indexes().some(([fields, options]) => fields.expiresAt && options.expireAfterSeconds === 0)).to.equal(true);
      }
      expect(models.Conversation.schema.indexes()).to.deep.include([{ ownerKey: 1, characterId: 1 }, { unique: true }]);
      expect(models.ChatMessage.schema.indexes()).to.deep.include([{ conversationId: 1, sequence: -1 }, { unique: true }]);
      try {
        await new models.ChatMessage({ content: "x".repeat(4001), role: "system" }).validate();
        expect.fail("Expected schema validation to reject invalid messages");
      } catch (error) { expect(error.errors).to.have.keys("content", "role", "conversationId", "sequence"); }
    } finally { await connection.close(); }
  });

  it("disables buffering and waits for all indexes before exposing a database", async () => {
    let initialized = 0, options;
    const connection = { asPromise: async () => {}, model: () => ({ init: async () => { initialized += 1; } }) };
    mock.method(mongoose, "createConnection", (_uri, settings) => { options = settings; return connection; });
    const db = await connectDatabase({ mongodbUri: "private", dbName: "database" });
    expect(options).to.include({ bufferCommands: false, dbName: "database" });
    expect(initialized).to.equal(Object.keys(db.models).length);
  });

  it("closes failed connections and preserves the original failure even if close also fails", async () => {
    let closed = false;
    const failure = new Error("connection failed");
    mock.method(mongoose, "createConnection", () => ({
      asPromise: async () => { throw failure; },
      close: async () => { closed = true; throw new Error("close failed"); },
    }));
    try { await connectDatabase({}); expect.fail(); }
    catch (error) { expect(error).to.equal(failure); }
    expect(closed).to.equal(true);
  });
});
