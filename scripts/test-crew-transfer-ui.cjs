const assert = require('node:assert/strict');
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const { createRequire } = require('node:module');
const { build } = require('esbuild');

async function main() {
    const runtime = process.env.STFC_TEST_RUNTIME_MODULES;
    if (!runtime) throw Error('Set STFC_TEST_RUNTIME_MODULES to the bundled Node packages directory');
    const { chromium } = createRequire(path.join(runtime,'package.json'))('playwright');
    const out = process.env.STFC_TEST_SCREENSHOTS || 'tmp-crew-transfer-ui';
    fs.mkdirSync(out,{recursive:true});
    const bundle = await build({stdin:{contents:`
        import React from 'react'; import {createRoot} from 'react-dom/client';
        import {ThemeProvider,createTheme,CssBaseline} from '@mui/material';
        import {SendCrewToMod,SavedCrewsButton} from './src/combatlog/components/SendCrewToMod';
        createRoot(document.getElementById('root')).render(<ThemeProvider theme={createTheme()}><CssBaseline/>
        <main style={{maxWidth:760,margin:'32px auto',padding:16}}><h2>Saved crew</h2>
        {location.search.includes('quick') ? <SavedCrewsButton base=""/> : <SendCrewToMod crew={{captain:'Archer',bridge:'Kirk · Riker',below:'Scotty'}} playerId={location.search.includes('without-player')?undefined:'player-a'}
          token="test-only-token" base="" name="Enterprise crew"/>}</main></ThemeProvider>);
    `,resolveDir:process.cwd(),loader:'tsx'},bundle:true,write:false,format:'iife',define:{'process.env.NODE_ENV':'"production"'}});
    let lastPreset, submitted = 0, saved = null, authPlayer = 'player-a';
    const server=http.createServer(async(req,res)=>{
        res.setHeader('Content-Type','application/json');
        if(req.url==='/auth/me') return res.end(JSON.stringify({client:{id:7,player_id:authPlayer}}));
        if(req.url==='/mod/crews' && req.method==='POST') {
            let text='';for await(const part of req) text+=part;
            const body=JSON.parse(text);assert.equal(body.name,'My stored crew');
            saved={crew_id:'saved-1',name:body.name,player_id:'player-a',
                crew:{...body.crew,below_deck:body.crew.below}};
            res.statusCode=201;return res.end(JSON.stringify(saved));
        }
        if(req.url==='/mod/crews') return res.end(JSON.stringify({crews:saved?[saved]:[]}));
        if(req.url==='/mod/crews/saved-1' && req.method==='DELETE') {saved=null;return res.end(JSON.stringify({ok:true}));}
        if(req.url==='/mod/crew-requests' && req.method==='POST') {
            let text=''; for await(const part of req) text+=part;
            const body=JSON.parse(text);
            assert.equal(body.confirm_replace_slot1,true); assert.equal(body.player_id,authPlayer || '');
            assert.equal(body.crew.below,'Scotty'); lastPreset=body.preset_name; ++submitted;
            res.statusCode=202;return res.end(JSON.stringify({request:{request_id:'test-request',status:'queued'}}));
        }
        if(req.url==='/mod/crew-requests/latest') return res.end(JSON.stringify({request:{request_id:'test-request',status:'delivered'}}));
        if(req.url==='/bundle.js') {res.setHeader('Content-Type','text/javascript');return res.end(bundle.outputFiles[0].contents);}
        res.setHeader('Content-Type','text/html');res.end('<!doctype html><meta name="viewport" content="width=device-width,initial-scale=1"><div id="root"></div><script src="/bundle.js"></script>');
    });
    await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
    const browser=await chromium.launch({headless:true,executablePath:process.env.STFC_TEST_CHROMIUM});
    try {
        const page=await browser.newPage({viewport:{width:1280,height:900}});
        const errors=[];page.on('pageerror',e=>errors.push(e.message));
        await page.goto('http://127.0.0.1:'+server.address().port);
        await page.getByRole('button',{name:'Save crew',exact:true}).click();
        await page.getByLabel('Crew name',{exact:true}).fill('My stored crew');
        await page.getByRole('button',{name:'Save',exact:true}).click();
        await page.getByRole('heading',{name:'Saved crews',exact:true}).waitFor();
        await page.getByText('My stored crew',{exact:true}).waitFor();
        await page.getByLabel('Crew name',{exact:true}).waitFor({state:'hidden'});
        await page.evaluate(()=>Promise.all(document.getAnimations().map(a=>a.finished.catch(()=>{}))));
        assert.match(await page.getByRole('dialog').innerText(),/Below decks: Scotty/);
        assert.equal(submitted,0);
        await page.setViewportSize({width:390,height:844});
        await page.screenshot({path:path.join(out,'saved-crews-mobile.png'),fullPage:true});
        assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth>innerWidth),false);
        await page.getByRole('button',{name:'Close',exact:true}).click();
        await page.getByRole('button',{name:'Saved crews',exact:true}).click();
        await page.getByRole('button',{name:'Send to mod',exact:true}).click();
        await page.getByRole('heading',{name:'Replace preset Slot 1?'}).waitFor();
        await page.evaluate(()=>Promise.all(document.getAnimations().map(a=>a.finished.catch(()=>{}))));
        assert.equal(await page.getByLabel('Preset name').inputValue(),'My stored crew');
        await page.getByRole('button',{name:'Cancel',exact:true}).click();
        await page.getByRole('button',{name:'Saved crews',exact:true}).click();
        await page.getByRole('button',{name:'Delete My stored crew',exact:true}).click();
        await page.getByRole('button',{name:'Delete',exact:true}).click();
        await page.getByText('No saved crews.',{exact:true}).waitFor();
        await page.getByRole('button',{name:'Close',exact:true}).click();
        await page.setViewportSize({width:1280,height:900});
        await page.getByRole('button',{name:'Send crew to mod'}).click();
        await page.getByRole('heading',{name:'Replace preset Slot 1?'}).waitFor();
        await page.evaluate(()=>Promise.all(document.getAnimations().map(a=>a.finished.catch(()=>{}))));
        assert.equal(submitted,0);
        assert.match(await page.getByRole('dialog').innerText(),/Below decks: Scotty/);
        await page.screenshot({path:path.join(out,'crew-confirm-desktop.png'),fullPage:true});
        await page.setViewportSize({width:390,height:844});
        await page.screenshot({path:path.join(out,'crew-confirm-mobile.png'),fullPage:true});
        assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth>innerWidth),false);
        await page.getByRole('button',{name:'Confirm transfer'}).click();
        await page.getByText('Queued for your mod',{exact:true}).waitFor();
        assert.equal(submitted,1);
        await page.getByText('Received by mod; awaiting in-game Save on preset Slot 1',{exact:true}).waitFor();
        assert.equal(await page.getByRole('button',{name:'Send crew to mod'}).isDisabled(),true);
        await page.reload();
        await page.evaluate(() => {
            const original = window.fetch.bind(window);
            window.fetch = (input, options) => String(input).endsWith('/auth/me')
                ? Promise.reject(new DOMException('signal timed out', 'TimeoutError')) : original(input, options);
        });
        await page.getByRole('button',{name:'Send crew to mod'}).click();
        await page.getByRole('button',{name:'Confirm transfer'}).click();
        await page.getByText('Website authentication timed out. No crew transfer was sent. Check that the website API is responding.',{exact:true}).waitFor();
        assert.equal(submitted,1);
        await page.reload();
        await page.evaluate(() => {
            const original = window.fetch.bind(window);
            window.fetch = (input, options) => String(input).endsWith('/mod/crew-requests')
                ? Promise.reject(new DOMException('signal timed out', 'TimeoutError')) : original(input, options);
        });
        await page.getByRole('button',{name:'Send crew to mod'}).click();
        await page.getByRole('button',{name:'Confirm transfer'}).click();
        await page.getByText('Website API timed out. Delivery is not confirmed; check the transfer status before retrying.',{exact:true}).waitFor();
        assert.equal(submitted,1);
        authPlayer=null;
        await page.goto('http://127.0.0.1:'+server.address().port+'/?without-player=1');
        await page.getByRole('button',{name:'Send crew to mod'}).click();
        await page.getByRole('button',{name:'Confirm transfer'}).click();
        await page.getByText('Queued for your mod',{exact:true}).waitFor();
        assert.equal(submitted,2,'individual api_clients identity must work without a second website player link');
        authPlayer='player-a';
        saved={crew_id:'saved-2',name:'Stored',player_id:authPlayer,crew:{captain:'Archer',bridge:['Kirk','Riker'],below:'Scotty'}};
        await page.setViewportSize({width:390,height:844});
        await page.goto('http://127.0.0.1:'+server.address().port+'/?quick');
        await page.evaluate(()=>localStorage.setItem('stfcBattleAccessToken','test-only-token'));
        await page.getByRole('button',{name:'Saved crews'}).click();
        await page.getByText('Received by mod',{exact:false}).waitFor();
        assert.ok(await page.getByRole('button',{name:'Send to mod'}).isDisabled());
        await page.getByRole('button',{name:'Close'}).click();
        await page.route('**/mod/crew-requests/latest',route=>route.fulfill({json:{request:null}}));
        await page.getByRole('button',{name:'Saved crews'}).click();
        await page.getByRole('button',{name:'Send to mod'}).click();
        await page.getByLabel('Preset name').fill('  ');
        assert.ok(await page.getByRole('button',{name:'Confirm transfer'}).isDisabled());
        await page.getByLabel('Preset name').fill('Borg 76');
        await page.getByRole('button',{name:'Confirm transfer'}).click();
        await page.getByText('Queued for your mod').waitFor();
        assert.equal(lastPreset,'Borg 76');
        assert.equal(saved.name,'Stored');
        assert.equal(submitted,3);
        assert.deepEqual(errors,[]);
        console.log('Crew transfer desktop/mobile confirmation, role display, account binding, single submission and polling UI checks passed');
    } finally {await browser.close();await new Promise(resolve=>server.close(resolve));}
}
main().catch(e=>{console.error(e);process.exitCode=1;});
