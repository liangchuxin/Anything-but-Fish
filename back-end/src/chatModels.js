"use strict";
const mongoose = require("mongoose");

function createChatModels(connection) {
  const { Schema } = mongoose;
  const guest = new Schema({
    ownerKey: { type: String, required: true, unique: true },
    expiresAt: { type: Date, required: true, expires: 0 },
  }, { timestamps: true, versionKey: false });
  const conversation = new Schema({
    ownerKey: { type: String, required: true },
    characterId: { type: String, enum: ["cislo", "ona", "ivan"], required: true },
    nextSequence: { type: Number, default: 0 },
    lockToken: String,
    lockExpiresAt: { type: Date, default: new Date(0) },
    expiresAt: { type: Date, expires: 0 },
  }, { timestamps: true, versionKey: false });
  conversation.index({ ownerKey: 1, characterId: 1 }, { unique: true });

  const message = new Schema({
    conversationId: { type: Schema.Types.ObjectId, ref: "Conversation", required: true },
    sequence: { type: Number, required: true },
    role: { type: String, enum: ["user", "assistant"], required: true },
    content: { type: String, required: true, maxlength: 4000 },
    expiresAt: { type: Date, expires: 0 },
  }, { timestamps: { createdAt: true, updatedAt: false }, versionKey: false });
  message.index({ conversationId: 1, sequence: -1 }, { unique: true });

  // Rate limits live in MongoDB so restarts and multiple API processes share a budget.
  const bucket = new Schema({
    _id: String,
    count: { type: Number, default: 0 },
    expiresAt: { type: Date, required: true, expires: 0 },
  }, { versionKey: false });
  return {
    GuestProfile: connection.model("GuestProfile", guest, "guestProfiles"),
    Conversation: connection.model("Conversation", conversation, "conversations"),
    ChatMessage: connection.model("ChatMessage", message, "chatMessages"),
    ChatRateBucket: connection.model("ChatRateBucket", bucket, "chatRateBuckets"),
  };
}
module.exports = { createChatModels };
