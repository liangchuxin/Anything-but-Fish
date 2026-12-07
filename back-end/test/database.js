"use strict";
const { randomBytes } = require("node:crypto");
const { readFileSync } = require("node:fs");
const dotenv = require("dotenv");
const { readConfig } = require("../src/config.js");
const { connectDatabase } = require("../src/database.js");

const ownedConnections = new WeakMap();
let privateEnv = {};
try { privateEnv = dotenv.parse(readFileSync(require("node:path").join(__dirname, "../.env"))); }
catch (error) { if (error.code !== "ENOENT") throw error; }
const hasAtlasTestDatabase = Boolean(process.env.TEST_MONGODB_URI || privateEnv.TEST_MONGODB_URI);

function atlasTestConfig(testUri, applicationUris, dbName) {
  let url;
  try { url = new URL(testUri); } catch { throw new Error("TEST_MONGODB_URI must be an Atlas SRV URI."); }
  if (url.protocol !== "mongodb+srv:" || !/\.mongodb\.net(?:\.cn)?$/.test(url.hostname)) {
    throw new Error("TEST_MONGODB_URI must point to a separate MongoDB Atlas test deployment.");
  }
  // Compare deployment domains, regardless of credentials, database, or SRV node prefix.
  const deployment = url.hostname.replace(/^[^.]+\./, "").toLowerCase();
  if (applicationUris.some((uri) => typeof uri === "string" && uri.toLowerCase().includes(`.${deployment}`))) {
    throw new Error("Refusing integration tests on the application Atlas deployment. Use a separate test deployment.");
  }
  if (!/^abf_(?:auth|chat|profile|inventory|chapter|preferences)_test_[a-f0-9]{32}$/.test(dbName)) throw new Error("Unsafe test database name.");
  return { mongodbUri: testUri, dbName };
}

async function openTestDatabase(kind, baseEnv) {
  const testUri = process.env.TEST_MONGODB_URI || privateEnv.TEST_MONGODB_URI;
  if (!testUri) return null;
  const settings = atlasTestConfig(testUri, [process.env.MONGODB_URI, privateEnv.MONGODB_URI],
    `abf_${kind}_test_${randomBytes(16).toString("hex")}`);
  const config = readConfig({ ...baseEnv, MONGODB_URI: settings.mongodbUri, MONGODB_DB_NAME: settings.dbName });
  let database;
  try { database = await connectDatabase(config); }
  catch { throw new Error("Atlas test connection failed. Check the test deployment credentials and network access."); }
  ownedConnections.set(database.connection, settings.dbName);
  return { ...database, config };
}

function assertOwned(database) {
  if (!ownedConnections.has(database.connection) || ownedConnections.get(database.connection) !== database.connection.name) {
    throw new Error("Refusing to clean a database not created by this test run.");
  }
}

async function clearTestDatabase(database) {
  if (!database) return;
  assertOwned(database);
  await Promise.all(Object.values(database.models).map((model) => model.deleteMany({})));
}

async function closeTestDatabase(database) {
  if (!database) return;
  try {
    assertOwned(database);
    await database.connection.dropDatabase();
  } finally { await database.connection.close(); }
}

module.exports = { hasAtlasTestDatabase, atlasTestConfig, openTestDatabase, clearTestDatabase, closeTestDatabase };
