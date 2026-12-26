const assert = require("node:assert/strict");
const http = require("node:http");
const path = require("node:path");
const fs = require("node:fs");
const { createRequire } = require("node:module");
const { build } = require("esbuild");
async function main() {
  const { chromium } = createRequire(
    path.join(process.env.STFC_TEST_RUNTIME_MODULES, "package.json"),
  )("playwright");
  const bundle = await build({
    stdin: {
      contents: `import React from 'react';import{createRoot}from'react-dom/client';import{QueryClient,QueryClientProvider}from'@tanstack/react-query';import{CrewFinder}from'./src/combatlog/components/CrewFinder';createRoot(document.getElementById('root')).render(<QueryClientProvider client={new QueryClient()}><CrewFinder id={1000} token="fixture-token" base="" player="a" target="Klingon Polaron Prototype (71)" data={{}} fleet={[{name:'Vengeance',art:47,faction:0}]}/></QueryClientProvider>);`,
      loader: "tsx",
      resolveDir: process.cwd(),
    },
    bundle: true,
    write: false,
    format: "iife",
    define: { "process.env.NODE_ENV": '"production"' },
  });
  const row = (id) => {
    const won = id >= 4 && id <= 10;
    return {
      event_id: id,
      battle_id: String(id),
      ship_id: "10",
      side: "initiator",
      player_id: won ? "b" : "a",
      hull_id: 47,
      ship_level: 75,
      ship_name: "Vengeance",
      loca_id: 9,
      opponent_hull_id: 4,
      opponent_ship_level: 71,
      opponent_ship_name: "Klingon Polaron Prototype",
      fleet_size: 1,
      target_start: 1,
      max_hhp: 100,
      initial_hhp: 100,
      final_hhp: won ? 80 : 0,
      max_shp: 50,
      target_final_hhp: won ? 0 : 50,
      captain_name: won ? "Winning Captain" : "Current Captain",
      bridge_crew: won ? "Winning A | Winning B" : "Current A | Current B",
      below_deck_crew: won ? (id >= 8 ? "Defense Test" : "Winning Below") : "Current Below",
      officer_context: "[]",
      combat_rounds: JSON.stringify([
        {
          round: 1,
          dealt: won ? 150 : 100,
          taken: won ? 20 : 120,
          hull: won ? 20 : 60,
          repair: 0,
          shieldRepair: null,
          polaron: 100,
          polaronBlocked: won ? 80 : 10,
          shots: 2,
          crits: 0,
        },
      ]),
      firing_pattern: JSON.stringify([
        {
          round: 1,
          subround: 0,
          index: 4,
          direction: "incoming",
          weapon: "Polaron Cannon",
          damage: 120,
        },
      ]),
      ability_triggers: "[]",
    };
  };
  let pages = 0;
  const transfers = [];
  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url, "http://fixture");
    res.setHeader("Content-Type", "application/json");
    if (url.pathname === "/ship-comparison/abilities")
      return res.end(
        JSON.stringify({
          abilities: [
            {
              officer_id: 12,
              officer_name: "Defense Test",
              ability_role: "below_decks",
              ability_name: "Polaron Defense",
              ability_text:
                "Increases your Polaron Mitigation against FKR Hostiles on FKR ships or the U.S.S. Vengeance.",
            },
          ],
        }),
      );
    if (url.pathname === "/ship-comparison/recent-builds") {
      assert.equal(url.searchParams.get("combat"), "1");
      pages++;
      if (pages === 2) {
        assert.equal(url.searchParams.get("beforeEvent"), "984");
        res.statusCode = 503;
        return res.end("{}");
      }
      if (pages === 4) {
        assert.equal(url.searchParams.get("beforeEvent"), "980");
        assert.equal(url.searchParams.get("limit"), "5");
      }
      if (pages === 3) {
        assert.equal(url.searchParams.get("beforeEvent"), "984");
        assert.equal(url.searchParams.get("limit"), "5");
      }
      const before = Number(url.searchParams.get("beforeEvent") || 1000);
      const ids = Array.from({ length: Math.min(Number(url.searchParams.get("limit")) - 1, before - 1) }, (_, i) => before - i - 1);
      return res.end(
        JSON.stringify({
          source: "parsed",
          builds: [row(1000), ...ids.map(row)],
          next: ids.length === Number(url.searchParams.get("limit")) - 1 ? ids.at(-1) : null,
        }),
      );
    }
    if (url.pathname === "/auth/me")
      return res.end(JSON.stringify({ client: { id: 1, player_id: "a" } }));
    if (url.pathname === "/mod/crew-requests" && req.method === "POST") {
      assert.equal(req.headers.authorization, "Bearer fixture-token");
      let data = "";
      for await (const chunk of req) data += chunk;
      transfers.push(JSON.parse(data));
      return res.end(
        JSON.stringify({ request: { request_id: String(transfers.length), status: "submitted" } }),
      );
    }
    if (url.pathname === "/bundle.js") {
      res.setHeader("Content-Type", "text/javascript");
      return res.end(bundle.outputFiles[0].contents);
    }
    res.setHeader("Content-Type", "text/html");
    res.end(
      '<!doctype html><meta name="viewport" content="width=device-width,initial-scale=1"><div id="root"></div><script src="/bundle.js"></script>',
    );
  });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  const browser = await chromium.launch({
    headless: true,
    executablePath: process.env.STFC_TEST_CHROMIUM,
  });
  try {
    const context = await browser.newContext({
      permissions: ["clipboard-read", "clipboard-write"],
      viewport: { width: 1280, height: 1000 },
    });
    const page = await context.newPage();
    const errors = [];
    page.on("pageerror", (e) => errors.push(e.message));
    await page.addInitScript(() => {
      const original = window.fetch;
      let failed = false;
      window.fetch = (input, init) => {
        if (!failed && String(input).includes("beforeEvent=980")) {
          failed = true;
          return Promise.reject(new DOMException("signal timed out", "TimeoutError"));
        }
        return original(input, init);
      };
    });
    await page.goto("http://127.0.0.1:" + server.address().port);
    await page.getByText("Observed farming pick", { exact: true }).waitFor();
    assert.ok(pages > 50, "full history beyond 750 was read");
    assert.match(await page.locator("body").innerText(), /1000 matching encounters/);
    await page.getByRole("button", { name: "Copy Observed farming pick", exact: true }).click();
    assert.match(
      await page.evaluate(() => navigator.clipboard.readText()),
      /Captain: Winning Captain/,
    );
    await page.getByRole("button", { name: "Send crew to mod", exact: true }).first().click();
    await page.getByRole("button", { name: "Confirm transfer", exact: true }).click();
    await page
      .getByText("Submitted to the game. Native save confirmation is still required.")
      .first()
      .waitFor();
    await page.getByRole("button", { name: "Send crew to mod", exact: true }).nth(1).click();
    await page.getByRole("button", { name: "Confirm transfer", exact: true }).click();
    await page.waitForFunction(
      () =>
        Array.from(document.querySelectorAll('[role="alert"]')).filter((n) =>
          n.textContent.includes("Submitted to the game."),
        ).length === 2,
    );
    assert.equal(transfers.length, 2);
    assert.equal(
      transfers[0].player_id,
      "a",
      "copied observation sends to requesting player, not other observed player",
    );
    assert.equal(transfers[0].crew.captain, "Winning Captain");
    assert.equal(transfers[1].crew.below, "Defense Test");
    assert.equal(transfers[1].confirm_replace_slot1, true);
    await page.getByText("Round-by-round damage and recovery", { exact: true }).first().click();
    await page
      .getByText("Firing sequence and ability activations", { exact: true })
      .first()
      .click();
    await page.getByText("Observed example and comparison", { exact: true }).click();
    const out = "tmp-combat-crews-ui";
    fs.mkdirSync(out, { recursive: true });
    await page.screenshot({ path: path.join(out, "desktop.png"), fullPage: true });
    await page.setViewportSize({ width: 390, height: 844 });
    assert.equal(
      await page.evaluate(() => document.documentElement.scrollWidth > innerWidth),
      false,
    );
    await page.screenshot({ path: path.join(out, "mobile.png"), fullPage: true });
    assert.deepEqual(errors, []);
    console.log(
      "Combat UI: complete 1000-run history, explanations, copy, both confirmed transfers, desktop/mobile passed",
    );
  } finally {
    await browser.close();
    await new Promise((r) => server.close(r));
  }
}
main().catch((e) => {
  console.error(e);
  process.exitCode = 1;
});
