"use strict";
const express = require("express");
const { getCharacterProfile, getChatModeRule } = require("../../characters");
const { getUnlockedChatContext } = require("../services/playerProfiles");
const { loadConversation, sendConversationMessage } = require("../services/conversations");
const { hashToken } = require("../security");
const { HttpError } = require("./auth");
const router = express.Router();
router.use((req, _res, next) => {
  if (req.method === "POST" && !req.is("application/json")) throw new HttpError(415, "Send requests as application/json.");
  next();
});
router.use(express.json({ limit: "16kb" }));
router.use("/:characterId", (req, res, next) => {
  if (!getCharacterProfile(req.params.characterId)) throw new HttpError(404, "Character not found.");
  const context = getUnlockedChatContext(res.locals.playerProfile, req.params.characterId);
  if (!context) throw new HttpError(403, "This character has not been unlocked for your account yet.");
  const mode = (req.method === "GET" ? req.query.mode : req.body?.mode) ?? "daily";
  if (!getChatModeRule(mode)) throw new HttpError(400, "Choose a valid chat mode.");
  res.locals.chatContext = context;
  res.locals.chatMode = mode;
  next();
});

async function consumeBudget(Model, key, limit) {
  const window = Math.floor(Date.now() / 60000);
  const _id = `${key}:${window}`;
  let bucket;
  try {
    bucket = await Model.findOneAndUpdate({ _id }, { $inc: { count: 1 },
      $setOnInsert: { expiresAt: new Date((window + 2) * 60000) } }, { upsert: true, returnDocument: "after" }).lean();
  } catch (error) {
    if (error.code !== 11000) throw error;
    bucket = await Model.findOneAndUpdate({ _id }, { $inc: { count: 1 } }, { returnDocument: "after" }).lean();
  }
  if (bucket.count > limit) throw new HttpError(429, "Too many chat requests. Please try again shortly.");
}

router.get("/:characterId", async (req, res) => {
  if (Object.keys(req.query).some((key) => !["mode", "before"].includes(key))) throw new HttpError(400, "Unknown conversation query.");
  let before;
  if (req.query.before !== undefined) {
    before = Number(req.query.before);
    if (typeof req.query.before !== "string" || !/^\d+$/.test(req.query.before) || !Number.isSafeInteger(before)) throw new HttpError(400, "Invalid history cursor.");
  }
  res.json(await loadConversation(req.app.locals.models, res.locals.player, req.params.characterId, before));
});
router.post("/:characterId", async (req, res) => {
  const body = req.body;
  if (!body || typeof body !== "object" || Array.isArray(body) || !Object.hasOwn(body, "message")
    || Object.keys(body).some((key) => !["message", "mode"].includes(key))) throw new HttpError(400, "Send only message and optional mode.");
  const message = typeof body.message === "string" ? body.message.trim() : "";
  if (!message || body.message.length > 2000) throw new HttpError(400, "Enter a message between 1 and 2000 characters.");
  const models = req.app.locals.models;
  const config = req.app.locals.config;
  await consumeBudget(models.ChatRateBucket, `ip:${hashToken(req.ip)}`, config.chatRateLimit * 3);
  await consumeBudget(models.ChatRateBucket, res.locals.player.ownerKey, config.chatRateLimit);
  const reply = await sendConversationMessage(models, res.locals.player, req.params.characterId, message, res.locals.chatContext,
    (input) => req.app.locals.generateChatReply({ ...input, mode: res.locals.chatMode }));
  res.json({ reply });
});
module.exports = router;
