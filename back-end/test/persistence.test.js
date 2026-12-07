"use strict";
const { expect } = require("chai");
const { createHmac } = require("node:crypto");
const { mock } = require("node:test");
const request = require("supertest");
const mongoose = require("mongoose");
const { createApp } = require("../src/app");
const { readConfig } = require("../src/config");
const { createModels, connectDatabase } = require("../src/database");

let identity = 0;
const messages = (count) => Array.from({ length: count }, (_, i) => ({ role: i % 2 ? "assistant" : "user", content: `Message ${i}` }));

function fixture(initial = [], generateChatReply = async () => "Reply") {
  const id = (++identity).toString(16).padStart(64, "0");
  const config = readConfig({ MONGODB_URI: "mongodb://test.example.invalid", JWT_SECRET: "j".repeat(64), TRUST_PROXY: "1" }, { requireDatabase: false });
  const secret = createHmac("sha256", config.jwtSecret).update("abf-chat-guest").digest("hex");
  const signature = createHmac("sha256", secret).update(id).digest("base64").replace(/=+$/, "");
  const cookie = `abf_chat_guest=${encodeURIComponent(`s:${id}.${signature}`)}`;
  const state = { record: initial.length ? { _id: id, ownerKey: `guest:${id}`, characterId: "cislo", revision: initial.length / 2, messages: initial } : null, writes: 0 };
  const ChatConversation = {
    db: { readyState: 1 },
    findOne(filter) {
      return { lean: async () => state.record?.ownerKey === filter.ownerKey && state.record.characterId === filter.characterId ? structuredClone(state.record) : null };
    },
    async create(record) {
      if (state.record) throw Object.assign(new Error("duplicate"), { code: 11000 });
      state.writes += 1;
      state.record = { _id: id, ...structuredClone(record) };
      return state.record;
    },
    async findOneAndUpdate(filter, update) {
      if (state.record.revision !== filter.revision) return null;
      if (state.failWrite) throw new Error("private database failure");
      state.writes += 1;
      Object.assign(state.record, structuredClone(update.$set));
      state.record.revision += update.$inc.revision;
      return structuredClone(state.record);
    },
  };
  const app = createApp({ config, models: { ChatConversation, PlayerProfile: { db: { readyState: 1 } } }, logger: { error() {} }, generateChatReply });
  const client = (method, url = "/api/game/chat/cislo") => request(app)[method](url).set("Cookie", cookie).set("X-Forwarded-For", `127.0.2.${identity}`);
  return { state, client };
}

describe("ChatConversation history and write boundaries (database doubles)", () => {
  it("paginates 100 messages with a stable cursor after appending and pruning", async () => {
    const { state, client } = fixture(messages(1000));
    const latest = (await client("get").expect(200)).body;
    expect(latest.messages).to.deep.equal(messages(1000).slice(900).map((entry, index) => ({ ...entry, sequence: 900 + index })));
    expect(latest).to.include({ hasMore: true, nextBefore: 900 });
    await client("post").send({ message: "New message" }).expect(200);
    expect(state.record.messages).to.have.length(1000);
    expect(state.record.messages[0].content).to.equal("Message 2");
    const older = (await client("get", `/api/game/chat/cislo?before=${latest.nextBefore}`).expect(200)).body;
    expect(older.messages).to.deep.equal(messages(1000).slice(800, 900).map((entry, index) => ({ ...entry, sequence: 800 + index })));
    expect(older).to.include({ hasMore: true, nextBefore: 800 });
    const oldest = (await client("get", "/api/game/chat/cislo?before=100").expect(200)).body;
    expect(oldest.messages).to.deep.equal(messages(1000).slice(2, 100).map((entry, index) => ({ ...entry, sequence: 2 + index })));
    expect(oldest).to.include({ hasMore: false, nextBefore: null });
    expect((await client("get", "/api/game/chat/cislo?before=0").expect(200)).body.messages).to.deep.equal([]);
  });

  it("stores a complete turn while sending only the latest 12 messages to the model", async () => {
    const original = messages(1000);
    const { state, client } = fixture(original, async (input) => {
      expect(input.history).to.deep.equal(original.slice(-12));
      expect(input.trustedContext).to.deep.equal({ relationshipTier: "reserved", unlockedFacts: [] });
      return " New reply ";
    });
    await client("post").send({ message: "New question" }).expect(200, { reply: "New reply" });
    expect(state.record.messages.slice(-2)).to.deep.equal([{ role: "user", content: "New question" }, { role: "assistant", content: "New reply" }]);
    expect(state.record.messages).to.have.length(1000);
    expect(state.record.revision).to.equal(501);
    expect(state.writes).to.equal(1);
    expect(state.record.expiresAt).to.be.instanceOf(Date);
  });

  it("returns empty history for missing or expired conversations and isolates another identity", async () => {
    const { state, client } = fixture();
    expect((await client("get").expect(200)).body).to.deep.equal({ messages: [], hasMore: false, nextBefore: null });
    await client("post").send({ message: "Hello" }).expect(200);
    expect((await client("get").expect(200)).body.messages).to.have.length(2);
    state.record.ownerKey = `guest:${"f".repeat(64)}`;
    expect((await client("get").expect(200)).body.messages).to.deep.equal([]);
    state.record.ownerKey = `guest:${state.record._id}`;
    state.record.expiresAt = new Date(0);
    expect((await client("get").expect(200)).body.messages).to.deep.equal([]);
  });

  it("rejects failed replies and writes without returning an unsaved turn", async () => {
    for (const reply of [null, " ", new Error("private upstream failure")]) {
      const { state, client } = fixture(messages(2), async () => {
        if (reply instanceof Error) throw reply;
        return reply;
      });
      const response = await client("post").send({ message: "Hello" }).expect(reply instanceof Error ? 500 : 502);
      expect(response.body.detail).not.to.include("private");
      expect(state.writes).to.equal(0);
      expect(state.record.messages).to.deep.equal(messages(2));
    }
    const { state, client } = fixture(messages(2));
    state.failWrite = true;
    await client("post").send({ message: "Hello" }).expect(500);
    expect(state.record.messages).to.deep.equal(messages(2));
  });

  it("rejects a stale revision rather than overwriting a competing turn", async () => {
    const { state, client } = fixture(messages(2), async () => {
      state.record.revision += 1;
      state.record.messages.push({ role: "user", content: "Other question" }, { role: "assistant", content: "Other reply" });
      return "Stale reply";
    });
    await client("post").send({ message: "Hello" }).expect(409);
    expect(state.writes).to.equal(0);
    expect(state.record.messages.at(-1).content).to.equal("Other reply");
  });
});

describe("Mongoose schema and connection safeguards", () => {
  afterEach(() => mock.restoreAll());
  it("uses public collections and validates bounded embedded messages, settings, and saves", async () => {
    const connection = mongoose.createConnection();
    try {
      const models = createModels(connection);
      expect(Object.keys(models).sort()).to.deep.equal(["ChatConversation", "PasswordResetToken", "PlayerProfile", "Session", "User"]);
      expect(models.ChatConversation.collection.name).to.equal("chatConversations");
      expect(models.ChatConversation.schema.indexes()).to.deep.include([{ ownerKey: 1, characterId: 1 }, { unique: true }]);
      for (const name of ["ChatConversation", "Session", "PasswordResetToken"]) {
        expect(models[name].schema.indexes().some(([fields, options]) => fields.expiresAt && options.expireAfterSeconds === 0)).to.equal(true);
      }
      const conversation = new models.ChatConversation({ ownerKey: `user:${"a".repeat(24)}`, characterId: "cislo", messages: messages(1000) });
      await conversation.validate();
      conversation.messages.push({ role: "assistant", content: "Too many" });
      expect(conversation.validateSync().errors).to.have.property("messages");
      conversation.messages = [{ role: "system", content: "Forbidden" }];
      expect(conversation.validateSync().errors).to.have.property("messages.0.role");
      const profile = new models.PlayerProfile({ userId: "a".repeat(24) });
      expect(profile.settings.language).to.equal("en");
      expect(profile.saveSlots).to.have.length(0);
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
