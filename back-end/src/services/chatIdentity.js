"use strict";
const { hashToken, randomToken } = require("../security");
const { readAccount, HttpError } = require("../routes/auth");
const { ensurePlayerProfile } = require("./playerProfiles");

const guestCookie = "abf_chat_guest";
const guestTtl = 7 * 24 * 60 * 60 * 1000;

function identifyChatPlayer({ config, models }) {
  return async (req, res, next) => {
    if (!config.cookieSecret || !models?.Conversation || models.Conversation.db.readyState !== 1) {
      throw new HttpError(503, "The database is unavailable. Please try again shortly.");
    }
    const token = req.cookies[config.cookieName] ?? req.signedCookies[config.cookieName];
    if (token !== undefined) {
      const user = await readAccount(req, { config, models });
      if (!user) throw new HttpError(401, "Your session has expired. Please log in again.");
      req.user = { id: user.id };
      res.locals.player = { ownerKey: `user:${user.id}`, userId: user._id };
      res.locals.playerProfile = await ensurePlayerProfile(models, user._id);
    } else {
      const id = req.signedCookies[guestCookie];
      let guest;
      if (typeof id === "string" && /^[a-f0-9]{64}$/.test(id)) {
        // TTL deletion is asynchronous; validate expiration before reusing an identity.
        guest = await models.GuestProfile.findOne({ ownerKey: `guest:${hashToken(id)}`, expiresAt: { $gt: new Date() } }).lean();
      }
      if (!guest) {
        const newId = randomToken();
        guest = await models.GuestProfile.create({ ownerKey: `guest:${hashToken(newId)}`, expiresAt: new Date(Date.now() + guestTtl) });
        res.cookie(guestCookie, newId, { signed: true, httpOnly: true, secure: config.secureCookies,
          sameSite: config.sameSite, path: "/api/game", maxAge: guestTtl });
      }
      res.locals.player = { ownerKey: guest.ownerKey, expiresAt: guest.expiresAt };
      res.locals.playerProfile = { characterProgress: [{ characterId: "cislo", relationshipTier: "reserved" }], storyUnlocks: [] };
    }
    next();
  };
}
module.exports = { identifyChatPlayer };
