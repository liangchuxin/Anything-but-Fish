"use strict";
const { hasAtlasTestDatabase } = require("./database.js");

const mochaHooks = {
  beforeAll() {
    if (!hasAtlasTestDatabase) process.stdout.write("Atlas integration tests are pending: TEST_MONGODB_URI is not configured.\n");
  },
};

module.exports = { mochaHooks };
