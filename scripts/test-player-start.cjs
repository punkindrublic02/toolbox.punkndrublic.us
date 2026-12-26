const assert = require("node:assert/strict");
const {chromium} = require("node:module").createRequire(
  require("node:path").join(process.env.STFC_TEST_RUNTIME_MODULES,"package.json"))("playwright");
async function test(){
  const bundle=await require("esbuild").build({stdin:{contents:`
    import React from "react";
    import {createRoot} from "react-dom/client";
    import {BrowserRouter} from "react-router-dom";
    import {AllianceStart} from "./src/pages/AllianceStart";
    import {ThemeProvider} from "@mui/material";
    import {stfcTheme} from "./src/theme";
    createRoot(document.querySelector("main#root")).render(<ThemeProvider theme={stfcTheme}><BrowserRouter><AllianceStart/></BrowserRouter></ThemeProvider>);
  `,resolveDir:process.cwd(),loader:"tsx"},bundle:true,write:false,define:{"process.env.NODE_ENV":'"production"'}});
  const browser=await chromium.launch({headless:true,executablePath:process.env.STFC_TEST_CHROMIUM});
  try{
    const page=await browser.newPage({viewport:{width:390,height:844}});
    page.setDefaultTimeout(4500);
    await page.addInitScript(()=>Object.defineProperty(navigator,"clipboard",{value:{writeText:async value=>window.copied=value}}));
    await page.route("**/*",async route=>{
      const req=route.request(), path=new URL(req.url()).pathname;
      if(path==="/")return route.fulfill({contentType:"text/html",body:'<meta name="viewport" content="width=device-width,initial-scale=1"><main id="root"></main><script src="/test.js"></script>'});
      if(path==="/test.js")return route.fulfill({contentType:"application/javascript",body:bundle.outputFiles[0].text});
      if(path==="/api/auth/self-register"){
        assert.equal(req.postDataJSON().alliance_id,"SWAT");
        return route.fulfill({json:{id:1,api_key:"fixture-one",display_name:"Test"}});
      }
      if(path==="/api/mod/crew-requests/latest"){
        assert.equal(req.method(),"GET");
        return route.fulfill({json:{request:{preset_name:"Example",status:"queued"}}});
      }
      if(path==="/api/auth/me"){
        assert.equal(req.headers().authorization,"Bearer fixture-two");
        return route.fulfill({json:{client:{id:2,display_name:"Second"}}});
      }
      return route.abort();
    });
    await page.goto("https://toolbox.punkndrublic.us/");
    const click=name=>page.getByRole("button",{name,exact:true}).click();
    const copied=()=>page.evaluate(()=>window.copied);
    await page.getByLabel(/Player name/).fill("Test");
    await page.getByLabel(/Alliance tag/).fill("SWAT");
    await click("Create token and connect");
    await click("Copy both sections");
    const toml=await copied();
    assert.match(toml,/website_sync_target = "alliance"/);
    assert.match(toml,/https:\/\/battleapi.punkndrublic.us\/submit/);
    assert.match(toml,/token = "fixture-one"/);
    assert.ok(!(await page.locator("body").innerText()).includes("fixture-one"));
    assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
    await page.getByLabel("[control] already exists").check();
    await click("Copy settings only [control]");
    assert.ok((await copied()).startsWith("website_crews = true"));
    await click("Check latest transfer");
    await page.getByText(/Waiting for the mod/).waitFor();
    await click("Forget token on this device");
    await page.setViewportSize({width:1280,height:900});
    await page.getByLabel("Personal token").fill("fixture-two");
    await click("Verify and connect");
    await page.getByLabel("[sync.targets.alliance] already exists").check();
    await click("Copy settings only [sync.targets.alliance]");
    assert.match(await copied(),/fixture-two/);
    assert.doesNotMatch(await copied(),/fixture-one|\[sync.targets/);
    console.log("Player Start registration, existing token, masked TOML, transfer status and mobile width passed");
  }finally{await browser.close();}
}
test().catch(e=>{console.error(e);process.exitCode=1;});
