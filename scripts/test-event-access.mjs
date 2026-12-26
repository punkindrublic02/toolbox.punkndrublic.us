import assert from "node:assert/strict";
import fs from "node:fs";
import vm from "node:vm";
import ts from "typescript";
import Database from "better-sqlite3";
import { authorizedEventIds } from "../local-sync/src/eventAccess.ts";
const source = ts.createSourceFile(
  "api.ts",
  fs.readFileSync(new URL("../local-sync/src/api.ts", import.meta.url), "utf8"),
  ts.ScriptTarget.Latest,
  true,
);
const original = source.statements.find(
  (n) => ts.isFunctionDeclaration(n) && n.name?.text === "eventAllianceScope",
);
assert.ok(original);
const code = ts.transpileModule(original.getText(source), {
  compilerOptions: { target: ts.ScriptTarget.ES2022 },
}).outputText;
const db = new Database(":memory:");
try {
  db.exec(`CREATE TABLE stfc_events(id INTEGER PRIMARY KEY,uploader_api_client_id INTEGER,uploader_player_id TEXT,uploader_alliance_id TEXT,raw_json TEXT);
 CREATE INDEX owner_client ON stfc_events(uploader_api_client_id);
 CREATE INDEX owner_player ON stfc_events(uploader_player_id);
 CREATE TABLE api_clients(id INTEGER PRIMARY KEY,player_id TEXT,is_active INTEGER,battlelogs_shared INTEGER);
 INSERT INTO api_clients VALUES(1,'own',1,0),(2,'private',1,0),(3,'shared',1,1),(4,'inactive',0,1);
 INSERT INTO stfc_events VALUES
 (1,1,'own','alpha','{}'),(2,2,'private','alpha','{}'),(3,3,'shared','beta','{}'),(4,4,'inactive','alpha','{}'),
 (5,NULL,'own','beta','{}'),(6,NULL,'shared','beta','{}'),(7,NULL,NULL,NULL,'{}'),(8,NULL,NULL,'alpha','{}'),
 (9,NULL,NULL,'beta','{}'),(10,1,'other','beta','{}');`);
  let cases = 0;
  for (const enforced of [false, true])
    for (const client of [
      undefined,
      { id: 0 },
      { id: 1, player_id: "own", alliance_id: "alpha" },
      { id: 2, player_id: "private", alliance_id: "legacy" },
      { id: 1, player_id: null, alliance_id: "alpha" },
      { id: 1, player_id: "own", alliance_id: null },
    ]) {
      const old = vm.runInNewContext(code + ";eventAllianceScope", {
        process: { env: { STFC_LEGACY_UNSCOPED_ALLIANCE_ID: "legacy" } },
        envFlag: () => enforced,
      })("e", client);
      const expected = db
        .prepare("SELECT e.id FROM stfc_events e WHERE 1=1 " + old.sql + " ORDER BY e.id")
        .all(...old.params);
      const next = authorizedEventIds(client, enforced, "legacy");
      const actual = db
        .prepare("SELECT id FROM (" + next.sql + ") ORDER BY id")
        .all(...next.params);
      assert.deepEqual(actual, expected, JSON.stringify({ enforced, client }));
      cases++;
    }
  const indexed = authorizedEventIds(
    { id: 1, player_id: "own", alliance_id: "alpha" },
    false,
    "legacy",
  );
  const plans = db
    .prepare("EXPLAIN QUERY PLAN " + indexed.sql)
    .all(...indexed.params)
    .map((r) => r.detail);
  assert.ok(plans.some((p) => p.includes("COVERING INDEX owner_client")));
  console.log(
    `Indexed access selection matches the original rules in ${cases} ownership/sharing/legacy cases`,
  );
} finally {
  db.close();
}
