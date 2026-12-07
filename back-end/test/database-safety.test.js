"use strict";
const { expect } = require("chai");
const { atlasTestConfig, clearTestDatabase, closeTestDatabase } = require("./database");
describe("Atlas integration-test cleanup guard", () => {
  const uri = "mongodb+srv://test:test@test.sandbox.mongodb.net/ignored";
  const name = `abf_chat_test_${"a".repeat(32)}`;
  it("requires an independent Atlas deployment and a generated temporary database name", () => {
    expect(atlasTestConfig(uri, ["mongodb+srv://app:app@app.production.mongodb.net/game"], name)).to.include({ dbName: name });
    for (const invalid of ["not-a-uri", "mongodb+srv://localhost/", "mongodb://test.sandbox.mongodb.net/"]) {
      expect(() => atlasTestConfig(invalid, [], name)).to.throw();
    }
    for (const applicationUri of ["mongodb+srv://app:app@test.sandbox.mongodb.net/game", "mongodb://test-shard-00-00.sandbox.mongodb.net/game"]) {
      expect(() => atlasTestConfig(uri, [applicationUri], name)).to.throw("Refusing");
    }
    expect(() => atlasTestConfig(uri, [], "anything_but_fish")).to.throw("Unsafe");
  });
  it("refuses cleanup on connections not created by this run", async () => {
    let closed = false;
    const database = { connection: { name, close: async () => { closed = true; } } };
    for (const clean of [clearTestDatabase, closeTestDatabase]) {
      try { await clean(database); expect.fail(); } catch (error) { expect(error.message).to.include("Refusing"); }
    }
    expect(closed).to.equal(true);
    await clearTestDatabase(null);
    await closeTestDatabase(null);
  });
});
