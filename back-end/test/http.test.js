"use strict";
const { createHmac } = require("node:crypto");
const { expect } = require("chai");
const supertest = require("supertest");
const clientIps = new WeakMap();
let nextClient = 1;
function request(app) {
  if (!clientIps.has(app)) clientIps.set(app, `127.0.1.${nextClient++}`);
  const client = supertest(app);
  return Object.fromEntries(["get", "post", "patch", "put", "options"].map((method) => [method,
    (...args) => client[method](...args).set("X-Forwarded-For", clientIps.get(app)),
  ]));
}
const { createApp } = require("../src/app.js");
const { readConfig } = require("../src/config.js");
const { hashPassword, issueSession } = require("../src/security.js");

const config = readConfig({ MONGODB_URI: "mongodb+srv://test.example.mongodb.net/", JWT_SECRET: "j".repeat(64), TRUST_PROXY: "1" });
const user = { id: "0123456789abcdef01234567", _id: "0123456789abcdef01234567", email: "player@example.com", authVersion: 0 };
const password = "River-light-2026";
const chatPath = "/api/game/chat/cislo";
const chapterPath = "/api/game/chapters/ancient-gold-coin";
const guestId = "f".repeat(64);
const guestHeader = () => `abf_chat_guest=${encodeURIComponent(`s:${guestId}.${createHmac("sha256", createHmac("sha256", config.jwtSecret).update("abf-chat-guest").digest("hex")).update(guestId).digest("base64").replace(/=+$/, "")}`)}`;
const authHeader = () => `${config.cookieName}=${issueSession(user, config).token}`;
const guestProfile = () => ({ userId: user._id,
  characterProgress: [{ characterId: "cislo", relationshipTier: "reserved" }], chapterProgress: [], storyUnlocks: [], gameRevision: 0 });
const query = (value) => ({ lean: async () => value, select: async () => value, session: async () => value });

function fixture() {
  const profile = guestProfile();
  const models = {
    User: { db: { readyState: 1, transaction: async (fn) => fn({}) },
      exists: async () => null,
      findOne: () => query(user), findById: () => query(user), create: async () => user, findByIdAndUpdate: async () => user },
    Session: { findOne: async () => ({}), create: async () => {}, deleteOne: async () => {}, deleteMany: () => query({}) },
    PasswordResetToken: { findOneAndDelete: () => query({ userId: user._id }) },
    PlayerProfile: { db: { readyState: 1 },
      findOne: () => query(profile),
      findOneAndUpdate: (_filter, update) => query({ ...profile, ...(update.$setOnInsert || update.$set) }),
    },
    ChatConversation: { db: { readyState: 1 }, findOne: () => query(null) },
  };
  const logs = [];
  const app = (extra = {}) => createApp({ config, models, logger: { error: (...args) => logs.push(args) }, ...extra });
  return { models, profile, logs, app };
}

describe("HTTP identity, validation, and failure contracts (database doubles)", () => {
  before(async () => { user.passwordHash = await hashPassword(password); });

  it("signs opaque guest cookies, reuses them across app rebuilds, and rotates forged identities", async () => {
    const { models, app } = fixture();
    const response = await request(app()).get(chatPath).expect(200);
    expect(response.headers["set-cookie"][0]).to.include("HttpOnly").and.include("SameSite=Lax").and.include("Path=/api/game").and.include("Max-Age=604800");
    const valid = await request(app()).get(chatPath).set("Cookie", guestHeader()).expect(200);
    expect(valid.headers["set-cookie"]).to.equal(undefined);
    for (const header of ["abf_chat_guest=unsigned", `${guestHeader()}x`]) {
      const fresh = await request(app()).get(chatPath).set("Cookie", header).expect(200);
      expect(fresh.headers["set-cookie"]).to.have.length(1);
    }
    const secure = await request(app({ config: { ...config, secureCookies: true, sameSite: "none" } })).get(chatPath).expect(200);
    expect(secure.headers["set-cookie"][0]).to.include("Secure").and.include("SameSite=None");
  });

  it("gives a verified account precedence and falls back to guest chat for invalid account cookies", async () => {
    const { app } = fixture();
    const account = authHeader();
    await request(app()).get(chatPath).set("Cookie", [account, guestHeader()]).expect(200);
    for (const header of [`${config.cookieName}=broken`, `${account}x`, `${config.cookieName}=s:forged`]) {
      await request(app()).get(chatPath).set("Cookie", [header, guestHeader()]).expect(200);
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
    for (const body of [[], {}, { message: " " }, { message: 1 }, { message: "x".repeat(2001) },
      { message: "Hi", mode: "daily" }, { message: "Hi", mode: "story" }]) {
      await request(app).post(chatPath).set("Cookie", guestHeader()).send(body).expect(400);
    }
    for (const query of ["before=no", "before=-1", "before=9007199254740992", "before=1&before=2", "guestId=forged", "mode=daily", "mode=story"]) {
      await request(app).get(`${chatPath}?${query}`).set("Cookie", guestHeader()).expect(400);
    }
    await request(app).get(`${chatPath}?before=0`).set("Cookie", guestHeader()).expect(200);
    await request(app).post(chatPath).type("form").send({ message: "Hi" }).expect(400);
    await request(app).post(chatPath).type("json").send("{").expect(400);
    await request(app).post(chatPath).send({ message: "x".repeat(17000) }).expect(413);
    await request(app).get(chatPath).set("Origin", "https://attacker.example").expect(403);
    const denied = await request(app).options(chatPath).set("Origin", "https://attacker.example").expect(204);
    expect(denied.headers["access-control-allow-origin"]).to.equal(undefined);
    const preflight = await request(app).options(chatPath).set("Origin", config.frontendOrigin).set("Access-Control-Request-Method", "POST").expect(204);
    expect(preflight.headers["access-control-allow-credentials"]).to.equal("true");
    expect(preflight.headers["access-control-allow-methods"]).to.equal("GET,POST,PATCH,PUT");
    expect(preflight.headers["access-control-allow-origin"]).to.equal(config.frontendOrigin);
  });

  it("reports disconnected storage and hides internal database failures", async () => {
    const { models, app, logs } = fixture();
    models.User.db.readyState = 0;
    models.ChatConversation.db.readyState = 0;
    await request(app()).get("/api/health").expect(503, { status: "unavailable" });
    const offline = await request(app()).get(chatPath).expect(503);
    expect(offline.body.detail).to.include("Chat history is unavailable");
    models.User.db.readyState = 1;
    models.ChatConversation.db.readyState = 1;
    models.ChatConversation.findOne = () => { throw new Error("SECRET URI"); };
    const response = await request(app()).get(chatPath).expect(500);
    expect(response.body.detail).not.to.include("SECRET");
    expect(JSON.stringify(logs)).not.to.include("SECRET");
  });

  it("preserves the chat response contract and uses only server-derived context", async () => {
    const { models, app } = fixture();
    let saved;
    models.ChatConversation.create = async (record) => { saved = record; return record; };
    const response = await request(app({ generateChatReply: async (input) => {
      expect(input).to.deep.equal({ characterId: "cislo", message: "Hello", history: [],
        trustedContext: { relationshipTier: "reserved", unlockedFacts: [] } });
      return "Hello, investigator.";
    } })).post(chatPath).set("Cookie", guestHeader()).send({ message: "  Hello  " }).expect(200);
    expect(response.body).to.deep.equal({ reply: "Hello, investigator." });
    expect(saved.messages.map((entry) => [entry.role, entry.content])).to.deep.equal([["user", "Hello"], ["assistant", response.body.reply]]);
    expect(saved.ownerKey).to.equal(`guest:${guestId}`);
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
