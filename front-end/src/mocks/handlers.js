import { http, HttpResponse } from "msw/http";
import { delay } from "msw/utils/delay";
import { chapters, characters, items, defaults, createProfile } from "./fixtures/game.js";

const headers = { "Cache-Control": "no-store", "X-Mock-Data": "shared-preview" };
const fail = (status, detail) => HttpResponse.json({ detail }, { status, headers });
const volume = (level) => Number.isInteger(level) && level >= 0 && level <= 100;
const exactFields = (data, fields) => data && typeof data === "object" && !Array.isArray(data)
  && Object.keys(data).length === fields.length && fields.every((key) => Object.hasOwn(data, key));
const plot = (id, title, description = []) => ({ id, title, description, collected: 1, total: 1 });

export function createGameHandlers({ baseUrl = "/api", scenario = "demo", delayMs = 250 } = {}) {
  if (typeof baseUrl !== "string" || !baseUrl.trim()) throw new Error("Provide a game API baseUrl.");
  if (!["demo", "empty", "error"].includes(scenario)) throw new Error("Unknown game mock scenario.");
  if (!Number.isInteger(delayMs) || delayMs < 0 || delayMs > 60000) throw new Error("Invalid mock delayMs.");
  const game = baseUrl.replace(/\/+$/, "") + "/game";
  const profile = createProfile(scenario === "empty");
  const { progress, inventory, unlocked, slots, onboarding } = profile;
  const available = ({ prerequisiteId }) => !prerequisiteId || progress[prerequisiteId].completedAt;
  const completed = () => chapters.filter(({ id }) => progress[id].completedAt);
  const respond = (handle) => async ({ request, params }) => {
    if (delayMs) await delay(delayMs);
    if (scenario === "error") return fail(503, "The game preview is unavailable.");
    const body = request.body ? await request.json().catch(() => null) : null;
    const data = handle(body, params);
    return data instanceof Response ? data : HttpResponse.json(data, { headers });
  };
  const withChapter = (handle) => respond((body, { chapterId }) => {
    const chapter = chapters.find(({ id }) => id === chapterId);
    if (!chapter) return fail(404, "Chapter not found.");
    if (!available(chapter)) return fail(403, "Complete the previous chapter first.");
    return handle(body, chapter, progress[chapterId]);
  });

  function award(itemId) {
    if (!itemId || inventory.items.some(({ id }) => id === itemId)) return [];
    const reward = items.find(({ id }) => id === itemId);
    inventory.items.push(reward);
    return [{ itemId, count: reward.count }];
  }

  return [
    http.get(`${game}/chapters`, respond(() => ({
      chapters: chapters.filter(available).map(({ id, title }) => {
        const { entryId, furthestEntryId, completedAt } = progress[id];
        return { id, title, entryId, furthestEntryId, completedAt };
      }),
      continue: profile.resume,
    }))),
    http.get(`${game}/chapters/:chapterId/progress`, withChapter((_body, _chapter, state) => state)),
    http.post(`${game}/chapters/:chapterId/progress`, withChapter((body, chapter, state) => {
      if (!exactFields(body, ["entryId"])) return fail(400, "Provide an entry ID.");
      const { entryId } = body;
      const index = chapter.entryIds.indexOf(entryId);
      const furthest = chapter.entryIds.indexOf(state.furthestEntryId);
      if (index < 0) return fail(400, "Story entry not found.");
      if (index > furthest + 1) return fail(409, "Continue from your saved progress.");
      if (index > furthest) state.furthestEntryId = entryId;
      state.entryId = entryId;
      profile.resume = { chapterId: chapter.id, entryId };
      const result = { ...state };
      const name = chapter.unlocks?.[entryId];
      if (name && !unlocked.has(name)) {
        unlocked.set(name, new Date().toISOString());
        result.unlockedCharacters = [{ name, displayName: characters[name].displayName }];
      }
      const rewards = award(chapter.entryRewards?.[entryId]);
      if (rewards.length) result.awardedItems = rewards;
      return result;
    })),
    http.post(`${game}/chapters/:chapterId/complete`, withChapter((body, chapter, state) => {
      if (!exactFields(body, [])) return fail(400, "Send an empty object to complete a chapter.");
      if (state.furthestEntryId !== chapter.entryIds.at(-1)) return fail(409, "Read to the end first.");
      const alreadyCompleted = Boolean(state.completedAt);
      state.completedAt ||= new Date().toISOString();
      const next = chapters.find(({ prerequisiteId }) => prerequisiteId === chapter.id);
      if (!alreadyCompleted && next) profile.resume = { chapterId: next.id, entryId: next.entryIds[0] };
      return { progress: state, alreadyCompleted, awardedItems: award(chapter.completionReward) };
    })),
    http.get(`${game}/characters`, respond(() => {
      const first = chapters[0];
      const state = progress[first.id];
      const unlockedFacts = first.factEntries.filter((id) => id <= state.furthestEntryId).length
        + (state.completedAt ? first.completionFacts : 0);
      return {
        characters: Array.from(unlocked, ([name, unlockedAt]) => ({ name, displayName: characters[name].displayName, unlockedAt })),
        progress: { unlockedCharacters: unlocked.size, unlockedFacts },
      };
    })),
    http.get(`${game}/inventory`, respond(() => inventory)),
    http.get(`${game}/collections`, respond(() => ({ items: completed().map(({ photo }) => photo) }))),
    http.get(`${game}/plots`, respond(() => ({ categories: [
      { id: "characters", title: "Characters", entries: Array.from(unlocked.keys(), (name) =>
        plot(name, characters[name].displayName, [characters[name].description])) },
      { id: "chapters", title: "Chapters", entries: completed().map(({ id, title }) => plot(id, title)) },
      { id: "objects", title: "Objects", entries: inventory.items.map((item) => plot(item.id, item.name, [item.description])) },
    ] }))),
    http.get(`${game}/settings/defaults`, respond(() => defaults)),
    http.get(`${game}/settings`, respond(() => ({ ...defaults, settings: profile.settings }))),
    http.patch(`${game}/settings`, respond((body) => {
      if (!exactFields(body, Object.keys(defaults.settings)) || !volume(body.soundVolume)
        || !volume(body.ambientVolume) || !["en", "zh"].includes(body.language)) return fail(400, "Invalid settings.");
      profile.settings = body;
      return { ...defaults, settings: profile.settings };
    })),
    http.get(`${game}/onboarding`, respond(() => onboarding)),
    http.patch(`${game}/onboarding`, respond((body) => {
      const keys = Object.keys(body ?? {});
      if (!keys.length || keys.some((key) => !Object.hasOwn(onboarding, key) || body[key] !== true)) {
        return fail(400, "Choose a guide to dismiss.");
      }
      return Object.assign(onboarding, body);
    })),
    http.get(`${game}/saves`, respond(() => ({ slots }))),
    http.put(`${game}/saves/:id`, respond((body, { id }) => {
      const slot = slots.find((slot) => slot.id === id);
      if (!slot) return fail(404, "Save slot not found.");
      const chapter = chapters.find(({ title }) => title === body?.chapterTitle);
      if (!chapter || !exactFields(body, ["chapterTitle", "page"]) || !Number.isSafeInteger(body.page)
        || body.page < 1 || body.page > chapter.entryIds.length) return fail(400, "Invalid page.");
      if (chapter.entryIds.indexOf(progress[chapter.id].furthestEntryId) < body.page - 1) {
        return fail(403, "Read this page before saving it.");
      }
      slot.save = { ...body, savedAt: new Date().toISOString() };
      return { slots };
    })),
    http.post(`${game}/saves/:id/load`, respond((_body, { id }) => {
      const slot = slots.find((slot) => slot.id === id);
      if (!slot) return fail(404, "Save slot not found.");
      if (!slot.save) return fail(409, "This save slot is empty.");
      return { chapterTitle: slot.save.chapterTitle, page: slot.save.page };
    })),
  ];
}
