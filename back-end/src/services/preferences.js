"use strict";
const { chapters, getChapter } = require("../data/chapters");
const { recordProgress } = require("./chapters");
const { HttpError } = require("../routes/auth");
const defaults = Object.freeze({ soundVolume: 70, ambientVolume: 50, language: "en" });
const slotIds = ["slot-1", "slot-2", "slot-3"];

function settingsFor(record) {
  return record ? { soundVolume: record.soundVolume, ambientVolume: record.ambientVolume, language: record.language } : { ...defaults };
}
async function readSettings(models, userId) {
  return { settings: settingsFor(await models.PlayerSettings.findOne({ userId }).lean()) };
}
async function writeSettings(models, userId, data) {
  if (![data.soundVolume, data.ambientVolume].every((value) => Number.isInteger(value) && value >= 0 && value <= 100)
    || !["en", "zh"].includes(data.language)) throw new HttpError(400, "Provide volumes from 0 to 100 and language as en or zh.");
  const values = settingsFor(data);
  let record;
  try { record = await models.PlayerSettings.findOneAndUpdate({ userId }, { $set: values }, { upsert: true, returnDocument: "after", runValidators: true }).lean(); }
  catch (error) {
    if (error.code !== 11000) throw error;
    record = await models.PlayerSettings.findOneAndUpdate({ userId }, { $set: values }, { returnDocument: "after", runValidators: true }).lean();
  }
  return { settings: settingsFor(record) };
}
function positionFor(record) {
  const chapter = getChapter(record.chapterId);
  const index = chapter?.entryIds.indexOf(record.entryId) ?? -1;
  if (index < 0) throw new HttpError(409, "This saved story entry is no longer available.");
  return { chapterTitle: chapter.title, page: index + 1 };
}
function requireSlot(slotId) {
  if (!slotIds.includes(slotId)) throw new HttpError(404, "Save slot not found.");
}
async function listSaves(models, userId) {
  const records = await models.SaveSlot.find({ userId }).lean();
  return { slots: slotIds.map((id) => {
    const record = records.find((item) => item.slotId === id);
    return { id, save: record ? { ...positionFor(record), savedAt: record.updatedAt } : null };
  }) };
}
async function writeSave(models, userId, profile, slotId, data) {
  requireSlot(slotId);
  const chapter = chapters.find((item) => item.title === data.chapterTitle);
  if (!chapter || !Number.isSafeInteger(data.page) || data.page < 1 || data.page > chapter.entryIds.length) {
    throw new HttpError(400, "Provide a valid chapter title and page.");
  }
  const progress = profile.chapterProgress?.find((item) => item.chapterId === chapter.id);
  const furthest = Math.max(0, chapter.entryIds.indexOf(progress?.furthestEntryId));
  if (data.page - 1 > furthest) throw new HttpError(409, "Read this part of the story before saving it.");
  const filter = { userId, slotId };
  const update = { $set: { chapterId: chapter.id, entryId: chapter.entryIds[data.page - 1] } };
  try { await models.SaveSlot.findOneAndUpdate(filter, update, { upsert: true, runValidators: true }); }
  catch (error) {
    if (error.code !== 11000) throw error;
    await models.SaveSlot.findOneAndUpdate(filter, update, { runValidators: true });
  }
  return listSaves(models, userId);
}
async function loadSave(models, userId, slotId) {
  requireSlot(slotId);
  const record = await models.SaveSlot.findOne({ userId, slotId }).lean();
  if (!record) throw new HttpError(409, "This save slot is empty.");
  const position = positionFor(record);
  // Restore the position through the existing progression rules, preserving rewards and discoveries.
  await recordProgress(models, userId, record.chapterId, record.entryId);
  return position;
}
module.exports = { readSettings, writeSettings, listSaves, writeSave, loadSave };
