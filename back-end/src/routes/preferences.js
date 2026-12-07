"use strict";
const express = require("express");
const { HttpError } = require("./auth");
const { readSettings, writeSettings, listSaves, writeSave, loadSave } = require("../services/preferences");
const router = express.Router();
function body(fields) {
  return [(req, _res, next) => {
    if (!req.is("application/json")) throw new HttpError(415, "Send requests as application/json.");
    next();
  }, express.json({ limit: "4kb" }), (req, _res, next) => {
    if (!req.body || typeof req.body !== "object" || Array.isArray(req.body) || Object.keys(req.body).length !== fields.length
      || fields.some((field) => !Object.hasOwn(req.body, field))) throw new HttpError(400, `Send only ${fields.join(", ")}.`);
    next();
  }];
}
router.get("/settings", async (req, res) => res.json(await readSettings(req.app.locals.models, req.user.id)));
router.patch("/settings", ...body(["soundVolume", "ambientVolume", "language"]), async (req, res) => res.json(await writeSettings(req.app.locals.models, req.user.id, req.body)));
router.get("/saves", async (req, res) => res.json(await listSaves(req.app.locals.models, req.user.id)));
router.put("/saves/:id", ...body(["chapterTitle", "page"]), async (req, res) => res.json(await writeSave(req.app.locals.models, req.user.id, res.locals.playerProfile, req.params.id, req.body)));
router.post("/saves/:id/load", async (req, res) => res.json(await loadSave(req.app.locals.models, req.user.id, req.params.id)));
module.exports = router;
