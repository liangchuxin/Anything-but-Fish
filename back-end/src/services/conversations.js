"use strict";
const { randomUUID } = require("node:crypto");
const { HttpError } = require("../routes/auth");

const MAX_STORED_MESSAGES = 1000;
const visible = () => ({ $or: [{ expiresAt: { $exists: false } }, { expiresAt: { $gt: new Date() } }] });

async function ensureConversation(models, player, characterId) {
  const filter = { ownerKey: player.ownerKey, characterId };
  try {
    return await models.Conversation.findOneAndUpdate(filter, { $setOnInsert: {
      ...filter, nextSequence: 0, lockExpiresAt: new Date(0), expiresAt: player.expiresAt,
    } }, { upsert: true, returnDocument: "after", timestamps: false }).lean();
  } catch (error) {
    if (error.code === 11000) return models.Conversation.findOne(filter).lean();
    throw error;
  }
}

async function loadConversation(models, player, characterId, before) {
  const conversation = await models.Conversation.findOne({ ownerKey: player.ownerKey, characterId, ...visible() }).lean();
  if (!conversation) return { messages: [], hasMore: false, nextBefore: null };
  const messages = await models.ChatMessage.find({
    conversationId: conversation._id, ...visible(), ...(before === undefined ? {} : { sequence: { $lt: before } }),
  }).sort({ sequence: -1 }).limit(101).lean();
  const hasMore = messages.length > 100;
  const page = messages.slice(0, 100).reverse();
  return { messages: page.map(({ role, content, sequence }) => ({ role, content, sequence })),
    hasMore, nextBefore: hasMore ? page[0].sequence : null };
}

async function sendConversationMessage(models, player, characterId, message, trustedContext, generateReply) {
  const saved = await ensureConversation(models, player, characterId);
  const lockToken = randomUUID();
  // A database lease serializes replies across processes and recovers after a crash.
  const conversation = await models.Conversation.findOneAndUpdate({
    _id: saved._id, lockExpiresAt: { $lte: new Date() }, ...visible(),
  }, { $set: { lockToken, lockExpiresAt: new Date(Date.now() + 90000) } }, { returnDocument: "after" }).lean();
  if (!conversation) throw new HttpError(409, "Wait for the previous reply, then reload the conversation.");
  try {
    const recent = await models.ChatMessage.find({ conversationId: conversation._id, ...visible() })
      .sort({ sequence: -1 }).limit(12).lean();
    const history = recent.reverse().map(({ role, content }) => ({ role, content }));
    const reply = await generateReply({ characterId, message, history, trustedContext });
    if (typeof reply !== "string" || !reply.trim() || reply.length > 4000) {
      throw new HttpError(502, "Chat is temporarily unavailable. Please try again.");
    }
    // Commit both messages and the sequence together; a failed reply saves no partial turn.
    await models.Conversation.db.transaction(async (session) => {
      const committed = await models.Conversation.updateOne({
        _id: conversation._id, lockToken, lockExpiresAt: { $gt: new Date() }, ...visible(),
      }, { $inc: { nextSequence: 2 }, $set: { lockExpiresAt: new Date(0) }, $unset: { lockToken: 1 } }, { session });
      if (committed.modifiedCount !== 1) throw new HttpError(409, "The conversation changed. Reload it before sending again.");
      await models.ChatMessage.create([
        { conversationId: conversation._id, sequence: conversation.nextSequence, role: "user", content: message, expiresAt: player.expiresAt },
        { conversationId: conversation._id, sequence: conversation.nextSequence + 1, role: "assistant", content: reply.trim(), expiresAt: player.expiresAt },
      ], { session, ordered: true });
      // Prune whole turns in the same transaction, keeping the indexed sequence monotonic.
      await models.ChatMessage.deleteMany({
        conversationId: conversation._id,
        sequence: { $lt: conversation.nextSequence + 2 - MAX_STORED_MESSAGES },
      }, { session });
    }, { writeConcern: { w: "majority" }, readPreference: "primary" });
    return reply.trim();
  } finally {
    await models.Conversation.updateOne({ _id: conversation._id, lockToken }, {
      $set: { lockExpiresAt: new Date(0) }, $unset: { lockToken: 1 },
    });
  }
}

module.exports = { loadConversation, sendConversationMessage, MAX_STORED_MESSAGES };
