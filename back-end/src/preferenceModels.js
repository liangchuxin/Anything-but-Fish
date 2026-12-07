"use strict";
const mongoose = require("mongoose");

function createPreferenceModels(connection) {
  const { Schema } = mongoose;
  const settings = new Schema({
    userId: { type: Schema.Types.ObjectId, ref: "User", required: true, unique: true },
    soundVolume: { type: Number, required: true, min: 0, max: 100, validate: Number.isInteger },
    ambientVolume: { type: Number, required: true, min: 0, max: 100, validate: Number.isInteger },
    language: { type: String, required: true, enum: ["en", "zh"] },
  }, { timestamps: true, versionKey: false });
  const save = new Schema({
    userId: { type: Schema.Types.ObjectId, ref: "User", required: true },
    slotId: { type: String, required: true, enum: ["slot-1", "slot-2", "slot-3"] },
    chapterId: { type: String, required: true },
    entryId: { type: Number, required: true, validate: Number.isSafeInteger },
  }, { timestamps: true, versionKey: false });
  save.index({ userId: 1, slotId: 1 }, { unique: true });
  return { PlayerSettings: connection.model("PlayerSettings", settings, "playerSettings"),
    SaveSlot: connection.model("SaveSlot", save, "saveSlots") };
}
module.exports = { createPreferenceModels };
