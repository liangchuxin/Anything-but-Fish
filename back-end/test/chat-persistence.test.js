"use strict";
const { expect } = require("chai");
const request = require("supertest");
const { createApp } = require("../src/app");
const { issueSession, dummyPasswordHash } = require("../src/security");
const { openTestDatabase, clearTestDatabase, closeTestDatabase } = require("./database");
const endpoint = "/api/game/chat/cislo";
const cookie = (response) => response.headers["set-cookie"][0].split(";")[0];

describe("MongoDB character conversation persistence", function () {
  let database, models, config, app, calls, testNumber = 0;
  const create = (options = {}) => {
    const instance = createApp({ config, models, logger: { error() {} },
      generateChatReply: async (input) => { calls.push(input); return `Reply to ${input.message}`; }, ...options });
    Object.defineProperty(instance.request, "ip", { value: `198.51.100.${testNumber}` });
    return instance;
  };
  before(async function () {
    database = await openTestDatabase("chat", { JWT_SECRET: "c".repeat(64) });
    if (!database) return this.skip();
    ({ models, config } = database);
  });
  beforeEach(() => { testNumber += 1; calls = []; app = create(); });
  afterEach(async () => { await clearTestDatabase(database); });
  after(async () => { await closeTestDatabase(database); });

  async function player(email = "reader@example.com") {
    const user = await models.User.create({ email, passwordHash: dummyPasswordHash });
    const session = issueSession(user, config);
    await models.Session.create({ userId: user._id, tokenHash: session.tokenHash, expiresAt: session.expiresAt });
    return { user, cookie: `${config.cookieName}=${session.token}` };
  }
  const post = (session, message, target = app) => request(target).post(endpoint).set("Cookie", session).send({ message });
  const get = (session, query = "", target = app) => request(target).get(endpoint + query).set("Cookie", session);

  it("stores guest chat in chatConversations and restores it after app recreation", async () => {
    const selection = await request(app).get("/api/game/characters").expect(200);
    const session = cookie(selection);
    expect(selection.body.characters.map((item) => item.name)).to.deep.equal(["cislo"]);
    expect(selection.headers["set-cookie"][0]).to.include("HttpOnly").and.include("Max-Age=604800");
    await post(session, "Hello").expect(200);
    const saved = await models.ChatConversation.findOne().lean();
    expect(models.ChatConversation.collection.name).to.equal("chatConversations");
    expect(saved.ownerKey).to.match(/^guest:[a-f0-9]{64}$/);
    expect(saved.expiresAt).to.be.instanceOf(Date);
    expect(saved.messages.map(({ content }) => content)).to.deep.equal(["Hello", "Reply to Hello"]);
    expect((await get(session, "", create()).expect(200)).body.messages.map(({ content }) => content))
      .to.deep.equal(["Hello", "Reply to Hello"]);
    expect((await request(create()).get(endpoint).expect(200)).body.messages).to.deep.equal([]);
  });

  it("isolates accounts and uses the same history for everyday and story questions", async () => {
    const first = await player();
    const second = await player("other@example.com");
    await post(first.cookie, "Hello").expect(200);
    await post(first.cookie, "What do you know about the coin?").expect(200);
    expect(calls.at(-1)).not.to.have.property("mode");
    expect(calls.at(-1).history.map(({ content }) => content)).to.deep.equal(["Hello", "Reply to Hello"]);
    expect((await get(first.cookie, "", create()).expect(200)).body.messages).to.have.length(4);
    expect((await get(second.cookie).expect(200)).body.messages).to.deep.equal([]);
    const saved = await models.ChatConversation.findOne({ ownerKey: `user:${first.user.id}` }).lean();
    expect(saved.expiresAt).to.equal(undefined);
  });

  it("pages stable message positions, trims to 1000, and sends only 12 messages to the model", async () => {
    const first = await player();
    await post(first.cookie, "Start").expect(200);
    const key = { ownerKey: `user:${first.user.id}`, characterId: "cislo" };
    await models.ChatConversation.updateOne(key, { $set: {
      messages: Array.from({ length: 1000 }, (_, i) => ({ role: i % 2 ? "assistant" : "user", content: `Message ${i}` })),
      revision: 500,
    } });
    const latest = (await get(first.cookie).expect(200)).body;
    expect(latest.messages).to.have.length(100);
    expect(latest.nextBefore).to.equal(900);
    expect(latest.messages[0].sequence).to.equal(900);
    const oldest = (await get(first.cookie, "?before=100").expect(200)).body;
    expect(oldest.messages[0].sequence).to.equal(0);
    expect(oldest).to.include({ hasMore: false, nextBefore: null });
    await post(first.cookie, "Continue").expect(200);
    expect(calls.at(-1).history).to.have.length(12);
    expect(calls.at(-1).history[0].content).to.equal("Message 988");
    const stored = await models.ChatConversation.findOne(key).lean();
    expect(stored.messages).to.have.length(1000);
    expect(stored.messages[0].content).to.equal("Message 2");
    expect(stored.revision).to.equal(501);
    const earlier = (await get(first.cookie, `?before=${latest.nextBefore}`).expect(200)).body;
    expect(earlier.messages[0].sequence).to.equal(800);
    expect(earlier.messages.at(-1).sequence).to.equal(899);
  });

  it("rejects stale writes and failed replies without adding a partial turn", async () => {
    const first = await player();
    await post(first.cookie, "First").expect(200);
    const key = { ownerKey: `user:${first.user.id}`, characterId: "cislo" };
    const competing = create({ generateChatReply: async () => {
      await models.ChatConversation.updateOne(key, { $inc: { revision: 1 } });
      return "Stale reply";
    } });
    await post(first.cookie, "Stale", competing).expect(409);
    const broken = create({ generateChatReply: async () => { throw new Error("SECRET"); } });
    const failure = await post(first.cookie, "Failed", broken).expect(500);
    expect(failure.body.detail).not.to.include("SECRET");
    expect((await models.ChatConversation.findOne(key).lean()).messages.map(({ content }) => content))
      .to.deep.equal(["First", "Reply to First"]);
    await post(first.cookie, "Retry").expect(200);
  });

  it("hides expired guest records before TTL deletion and starts fresh on the next message", async () => {
    const session = cookie(await request(app).get(endpoint).expect(200));
    await post(session, "Old").expect(200);
    await models.ChatConversation.updateOne({}, { $set: { expiresAt: new Date(0) } });
    expect((await get(session).expect(200)).body.messages).to.deep.equal([]);
    await post(session, "Fresh").expect(200);
    expect((await get(session).expect(200)).body.messages.map(({ content }) => content))
      .to.deep.equal(["Fresh", "Reply to Fresh"]);
  });

  it("rejects client context, locked characters, and invalid pagination", async () => {
    const guest = request.agent(app);
    for (const extra of [{ mode: "daily" }, { mode: "story" }, { history: [] }, { userId: "someone" }]) {
      await guest.post(endpoint).send({ message: "Hello", ...extra }).expect(400);
    }
    for (const query of ["before=-1", "before=no", "before=9007199254740992", "before=1&before=2", "mode=story"]) {
      await guest.get(`${endpoint}?${query}`).expect(400);
    }
    await guest.post("/api/game/chat/ona").send({ message: "Hello" }).expect(403);
    await guest.get("/api/game/chat/unknown").expect(404);
    expect(await models.ChatConversation.countDocuments()).to.equal(0);
  });
});
