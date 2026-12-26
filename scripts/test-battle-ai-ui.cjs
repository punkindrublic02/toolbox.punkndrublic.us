const assert = require('node:assert/strict');
const path=require('node:path');
const {chromium}=require('node:module').createRequire(path.join(process.env.STFC_TEST_RUNTIME_MODULES,'package.json'))('playwright');
(async()=>{
 const browser=await chromium.launch({headless:true,executablePath:process.env.STFC_TEST_CHROMIUM});
 try {
  const page=await browser.newPage({viewport:{width:1280,height:850}});
  page.setDefaultTimeout(8000);
  page.on("pageerror",e=>console.error(e.message.slice(0,180)));
  await page.route("**/*",async route=>{
    const req=route.request(), name=new URL(req.url()).pathname;
    if(name==='/' || /^\/bundle\.[A-Za-z0-9]+\.js$/.test(name))return route.fulfill({path:path.join('dist',name==='/'?'index.html':name)});
    if(name==='/data/game-data/all.json')return route.fulfill({json:{ship:{},hostile:{one:{id:1,loca_id:2,level:72,strength:100}},
      translations:{ships:[{id:2,key:'ship_name',text:'Klingon Polaron Solo Squadron'}],officer_names:[]}}});
    if(name==='/api/ai/stfc-ai-assist'){
      const filters=req.postDataJSON().context.filters;
      assert.equal(filters.level,72);
      assert.equal(filters.scope,'shared');
      assert.equal(req.headers().authorization,undefined);
      return route.fulfill({json:{source:'ai-guided',answer:'Test comparison',evidence:[{ship:'Velox',target:'Polaron',level:72,runs:3,survived_kills:2,sample_size:3}]}});
    }
    return route.abort();
  });
  await page.goto('https://toolbox.punkndrublic.us/');
  await page.getByRole('button',{name:'Battles',exact:true}).click();
  await page.locator('a[href="/combatlogs"]:visible').waitFor();
  await page.getByText('Try Battle AI without a token').click();
  await page.getByLabel('Hostile and level').fill('polaron 72');
  await page.getByRole('option',{name:/Klingon Polaron/}).click();
  await page.getByText('Analyze crews').click();
  await page.getByText('Test comparison').waitFor();
  await page.setViewportSize({width:390,height:844});
  await page.goto('https://toolbox.punkndrublic.us/');
  await page.getByText('Register or connect').click();
  await page.getByText('Create token and connect').waitFor();
  assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
  console.log("Built navigation, guest crew analysis and mobile registration passed");
 } finally {await browser.close()}
})().catch(e=>{console.error(e);process.exitCode=1});
