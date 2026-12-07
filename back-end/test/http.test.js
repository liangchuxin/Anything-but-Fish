"use strict";
const { createHmac } = require("node:crypto");
const { expect } = require("chai");
const request = require("supertest");
const { createApp } = require("../src/app.js");
const { readConfig } = require("../src/config.js");
const { hashPassword, hashToken, issueSession } = require("../src/security.js");

const config = readConfig({ MONGODB_URI: "mongodb+srv://test.example.mongodb.net/", JWT_SECRET: "j".repeat(64), COOKIE_SECRET: "s".repeat(64) });
const user = { id: "0123456789abcdef01234567", _id: "0123456789abcdef01234567", email: "player@example.com", authVersion: 0 };
const password = "River-light-2026";
const chatPath = "/api/game/chat/cislo";
const chapterPath = "/api/game/chapters/ancient-gold-coin";
const guestId = "f".repeat(64);
const guestHeader = () => `abf_chat_guest=${encodeURIComponent(`s:${guestId}.${createHmac("sha256", config.cookieSecret).update(guestId).digest("base64").replace(/=+$/, "")}`)}`;
const authHeader = () => `${config.cookieName}=${issueSession(user, config).token}`;
const guestProfile = () => ({ ownerKey: `guest:${hashToken(guestId)}`, expiresAt: new Date(Date.now() + 60000),
  characterProgress: [{ characterId: "cislo", relationshipTier: "reserved" }], chapterProgress: [], storyUnlocks: [], gameRevision: 0 });
const query = (value) => ({ lean: async () => value, select: async () => value, session: async () => value });

function fixture() {
  const profile = guestProfile();
  const models = {
    User: { db: { readyState: 1, transaction: async (fn) => fn({}) },
      findOne: () => query(user), findById: () => query(user), create: async () => user, findByIdAndUpdate: async () => user },
    Session: { findOne: async () => ({}), create: async () => {}, deleteOne: async () => {}, deleteMany: () => query({}) },
    PasswordResetToken: { findOneAndDelete: () => query({ userId: user._id }) },
    PlayerProfile: { db: { readyState: 1 },
      findOne: () => query(profile),
      findOneAndUpdate: (_filter, update) => query({ ...profile, ...(update.$setOnInsert || update.$set) }),
    },
    GuestProfile: { findOne: () => query(profile), create: async (values) => values },
    Conversation: { db: { readyState: 1 }, findOne: () => query(null) },
    ChatRateBucket: { findOneAndUpdate: () => query({ count: 1 }) },
  };
  const logs = [];
  const app = (extra = {}) => createApp({ config, models, logger: { error: (...args) => logs.push(args) }, ...extra });
  return { models, profile, logs, app };
}

describe("HTTP identity, validation, and failure contracts (database doubles)", () => {
  before(async () => { user.passwordHash = await hashPassword(password); });

  it("signs opaque guest cookies, reuses them across app rebuilds, and rotates forged or expired identities", async () => {
    const { models, app } = fixture();
    const response = await request(app()).get(chatPath).expect(200);
    expect(response.headers["set-cookie"][0]).to.include("HttpOnly").and.include("SameSite=Lax").and.include("Path=/api/game").and.include("Max-Age=604800");
    const valid = await request(app()).get(chatPath).set("Cookie", guestHeader()).expect(200);
    expect(valid.headers["set-cookie"]).to.equal(undefined);
    for (const header of ["abf_chat_guest=unsigned", `${guestHeader()}x`]) {
      const fresh = await request(app()).get(chatPath).set("Cookie", header).expect(200);
      expect(fresh.headers["set-cookie"]).to.have.length(1);
    }
    models.GuestProfile.findOne = () => query(null);
    expect((await request(app()).get(chatPath).set("Cookie", guestHeader()).expect(200)).headers["set-cookie"]).to.have.length(1);
    const secure = await request(app({ config: { ...config, secureCookies: true, sameSite: "none" } })).get(chatPath).expect(200);
    expect(secure.headers["set-cookie"][0]).to.include("Secure").and.include("SameSite=None");
  });

  it("gives a verified account precedence over a guest and rejects invalid account cookies", async () => {
    const { app } = fixture();
    const account = authHeader();
    await request(app()).get(chatPath).set("Cookie", [account, guestHeader()]).expect(200);
    for (const header of [`${config.cookieName}=broken`, `${account}x`, `${config.cookieName}=s:forged`]) {
      await request(app()).get(chatPath).set("Cookie", [header, guestHeader()]).expect(401);
    }
    expect((await request(app()).get("/api/game/characters").set("Cookie", guestHeader()).expect(200)).body.characters.map((item) => item.name)).to.deep.equal(["cislo"]);
  });

  it("denies locked character reads/writes, guest chapter writes, and untrusted context fields", async () => {
    const app = fixture().app();
    for (const method of ["get", "post"]) {
      const req = request(app)[method]("/api/game/chat/ona").set("Cookie", guestHeader());
      await (method === "post" ? req.send({ message: "Hi" }) : req).expect(403);
    }
    await request(app).get(`${chapterPath}/progress`).set("Cookie", guestHeader()).expect(401);
    for (const injection of [{ userId: user.id }, { guestId }, { history: [] }, { trustedContext: {} }, { relationshipTier: "more_open" }]) {
      await request(app).post(chatPath).set("Cookie", guestHeader()).send({ message: "Hi", ...injection }).expect(400);
    }
    await request(app).get("/api/game/chat/unknown").expect(404);
    await request(app).get("/api/game/missing").expect(404);
  });

  it("validates input, JSON limits, cursors, and origins before any model call can send a reply", async () => {
    const app = fixture().app();
    for (const body of [[], {}, { message: " " }, { message: 1 }, { message: "x".repeat(2001) }]) {
      await request(app).post(chatPath).set("Cookie", guestHeader()).send(body).expect(400);
    }
    for (const query of ["before=no", "before=-1", "before=9007199254740992", "before=1&before=2", "guestId=forged"]) {
      await request(app).get(`${chatPath}?${query}`).set("Cookie", guestHeader()).expect(400);
    }
    await request(app).get(`${chatPath}?before=0`).set("Cookie", guestHeader()).expect(200);
    await request(app).post(chatPath).type("form").send({ message: "Hi" }).expect(415);
    await request(app).post(chatPath).type("json").send("{").expect(400);
    await request(app).post(chatPath).send({ message: "x".repeat(17000) }).expect(413);
    for (const method of ["get", "options"]) await request(app)[method](chatPath).set("Origin", "https://attacker.example").expect(403);
    const preflight = await request(app).options(chatPath).set("Origin", config.frontendOrigin).set("Access-Control-Request-Method", "POST").expect(204);
    expect(preflight.headers["access-control-allow-credentials"]).to.equal("true");
    expect(preflight.headers["access-control-allow-methods"]).to.equal("GET,POST,PATCH,PUT,OPTIONS");
    expect(preflight.headers["access-control-allow-origin"]).to.equal(config.frontendOrigin);
  });

  it("returns safe 503 errors for disconnected and failing databases without issuing identities", async () => {
    const { models, app, logs } = fixture();
    models.User.db.readyState = 0;
    models.Conversation.db.readyState = 0;
    await request(app()).get("/api/health").expect(503, { status: "unavailable" });
    const offline = await request(app()).get(chatPath).expect(503);
    expect(offline.body.detail).to.include("database is unavailable");
    expect(offline.headers["set-cookie"]).to.equal(undefined);
    models.User.db.readyState = 1;
    models.Conversation.db.readyState = 1;
    models.GuestProfile.create = () => { throw Object.assign(new Error("SECRET URI"), { name: "MongoNetworkError" }); };
    const response = await request(app()).post(chatPath).send({ message: "Hi" }).expect(503);
    expect(response.body.detail).to.include("database is unavailable");
    expect(response.headers["set-cookie"]).to.equal(undefined);
    expect(JSON.stringify(logs)).not.to.include("SECRET");
  });

  it("enforces MongoDB rate budgets including duplicate bucket creation races", async () => {
    const { models, app } = fixture();
    let calls = 0;
    models.ChatRateBucket.findOneAndUpdate = () => {
      calls += 1;
      if (calls === 1) throw Object.assign(new Error(), { code: 11000 });
      return query({ count: 1000 });
    };
    await request(app()).post(chatPath).send({ message: "Hello" }).expect(429);
    expect(calls).to.equal(2);
    models.ChatRateBucket.findOneAndUpdate = () => { throw new Error("SECRET"); };
    const bad = await request(app()).post(chatPath).send({ message: "Hello" }).expect(500);
    expect(bad.body.detail).not.to.include("SECRET");
  });

  it("preserves the chat response contract and supplies only server-derived context to the generator", async () => {
    const { models, app } = fixture();
    const conversation = { _id: "conversation", nextSequence: 0 };
    models.Conversation.findOneAndUpdate = () => query(conversation);
    models.Conversation.updateOne = async () => ({ modifiedCount: 1 });
    models.Conversation.db = { readyState: 1, transaction: async (fn) => fn({}) };
    let saved;
    models.ChatMessage = {
      find: () => ({ sort() { return this; }, limit() { return this; }, lean: async () => [] }),
      create: async (messages) => { saved = messages; }, deleteMany: async () => {},
    };
    const response = await request(app({ generateChatReply: async (input) => {
      expect(input).to.deep.equal({ characterId: "cislo", mode: "daily", message: "Hello", history: [],
        trustedContext: { relationshipTier: "reserved", unlockedFacts: [] } });
      return "Hello, investigator.";
    } })).post(chatPath).set("Cookie", guestHeader()).send({ message: "  Hello  " }).expect(200);
    expect(response.body).to.deep.equal({ reply: "Hello, investigator." });
    expect(saved.map((entry) => [entry.role, entry.content])).to.deep.equal([["user", "Hello"], ["assistant", response.body.reply]]);
  });

  it("routes authenticated chapter checkpoints through server rules", async () => {
    const { app } = fixture();
    const account = authHeader();
    await request(app()).get(`${chapterPath}/progress`).set("Cookie", account).expect(200);
    const progress = await request(app()).post(`${chapterPath}/progress`).set("Cookie", account).send({ entryId: 1001 }).expect(200);
    expect(progress.body.entryId).to.equal(1001);
    await request(app()).post(`${chapterPath}/complete`).set("Cookie", account).send({}).expect(409);
  });

  it("keeps authentication response and revocation contracts", async () => {
    const { app } = fixture();
    await request(app()).get("/api/health").expect(200);
    await request(app()).get("/api/missing").expect(404);
    await request(app()).post("/api/auth/register").send({ email: user.email, password }).expect(201);
    const login = await request(app()).post("/api/auth/login").send({ email: user.email, password }).expect(200);
    expect(login.body).to.deep.equal({ user: { id: user.id, email: user.email } });
    expect(login.headers["set-cookie"][0]).to.include("HttpOnly");
    await request(app()).get("/api/auth/me").set("Cookie", authHeader()).expect(200);
    await request(app()).get("/api/auth/me").expect(401);
    await request(app()).post("/api/auth/logout").set("Cookie", authHeader()).send({}).expect(204);
    await request(app()).post("/api/auth/logout").send({}).expect(204);
    await request(app()).post("/api/auth/forgot-password").send({ email: user.email }).expect(503);
    await request(app()).post("/api/auth/reset-password").send({ token: "a".repeat(64), password }).expect(200);
  });

  it("handles auth validation, duplicate accounts, rejected passwords and recovery tokens", async () => {
    const { models, app } = fixture();
    await request(app()).post("/api/auth/register").send({ email: "invalid", password }).expect(400);
    await request(app()).post("/api/auth/login").send({ email: user.email, password: "wrong" }).expect(401);
    models.User.findOne = () => query(null);
    await request(app()).post("/api/auth/login").send({ email: user.email, password }).expect(401);
    models.User.create = () => { throw Object.assign(new Error(), { code: 11000 }); };
    await request(app()).post("/api/auth/register").send({ email: user.email, password }).expect(409);
    models.User.create = () => { throw new Error("SECRET"); };
    await request(app()).post("/api/auth/register").send({ email: user.email, password }).expect(500);
    models.PasswordResetToken.findOneAndDelete = () => query(null);
    await request(app()).post("/api/auth/reset-password").send({ token: "a".repeat(64), password }).expect(400);
    models.PasswordResetToken.findOneAndDelete = () => query({ userId: user.id });
    models.User.findByIdAndUpdate = async () => null;
    await request(app()).post("/api/auth/reset-password").send({ token: "a".repeat(64), password }).expect(400);
    const limited = app({ config: { ...config, authRateLimit: 1 } });
    await request(limited).post("/api/auth/login").send({}).expect(400);
    await request(limited).post("/api/auth/login").send({}).expect(429);
  });
});
