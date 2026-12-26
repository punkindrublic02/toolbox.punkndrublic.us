import * as React from "react";
import { Link as RouterLink } from "react-router-dom";
import {
  Alert, Box, Button, Chip, Divider, FormControlLabel, Link, Paper, Snackbar, Stack,
  Switch, TextField, Typography, ToggleButton, ToggleButtonGroup,
} from "@mui/material";
import ContentCopyIcon from "@mui/icons-material/ContentCopy";
import { Frame } from "../components/Frame";
import { LOCAL_SYNC_BASE_URL } from "../localSyncBase";

const TOKEN_KEY = "stfcBattleAccessToken";
const NAME_KEY = "stfcPlayerName";
const control = '[control]\nwebsite_crews = true\nwebsite_sync_target = "alliance"';
function syncTarget(token: string) {
  return [
    "[sync.targets.alliance]",
    'url = "https://battleapi.punkndrublic.us/submit"',
    "token = " + JSON.stringify(token),
    "battlelogs = true", "debug = false", "logging = true", "verify_ssl = true",
  ].join("\n");
}
const transferLabels: Record<string,string> = {
  queued: "Waiting for the mod to pick up the crew. Keep the game open. If the request expires, check the token and sync target in step 2.",
  delivered: "The mod picked up the crew. Review Slot 1 and press Save in game before the request expires.",
  submitted: "The mod submitted the crew. Check Slot 1 in game, then apply the preset to your ship.",
  expired: "The five-minute window ended. Check your mod settings before sending again.",
  rejected: "The mod rejected this crew. Check the officers and available seats in game.",
};

async function api(path: string, token: string, method = "GET", body?: object) {
  const response = await fetch(LOCAL_SYNC_BASE_URL + path, {
    method, cache: "no-store", signal: AbortSignal.timeout(15000),
    headers: {
      ...(token ? {Authorization: "Bearer " + token} : {}),
      ...(body ? {"Content-Type": "application/json"} : {}),
    },
    body: body ? JSON.stringify(body) : undefined,
  });
  const result = await response.json().catch(() => null);
  if (!response.ok || !result)
    throw Error(result?.error || "The website API could not complete this request (HTTP " + response.status + ").");
  return result;
}

function Step({number, title, children}: {number:number; title:string; children:React.ReactNode}) {
  return <Paper variant="outlined" sx={{p:{xs:2,sm:3},borderRadius:2}}>
    <Stack spacing={2}>
      <Stack direction="row" alignItems="center" spacing={1.5}>
        <Chip label={number} color="primary" size="small"/>
        <Typography variant="h6" component="h2">{title}</Typography>
      </Stack>
      {children}
    </Stack>
  </Paper>;
}

export function AllianceStart() {
  const [token,setToken] = React.useState(() => localStorage.getItem(TOKEN_KEY)?.trim() || "");
  const [mode,setMode] = React.useState<"new"|"existing">(token ? "existing" : "new");
  const [name,setName] = React.useState(() => localStorage.getItem(NAME_KEY) || "");
  const [alliance,setAlliance] = React.useState("");
  const [invite,setInvite] = React.useState("");
  const [shared,setShared] = React.useState(true);
  const [connected,setConnected] = React.useState(false);
  const [busy,setBusy] = React.useState("");
  const [error,setError] = React.useState("");
  const [notice,setNotice] = React.useState("");
  const [existingControl,setExistingControl] = React.useState(false);
  const [existingSync,setExistingSync] = React.useState(false);
  const [transfer,setTransfer] = React.useState("");
  const [show,setShow] = React.useState(false);
  const active = connected ? token.trim() : "";
  const sections = [
    {text:control, existing:existingControl, toggle:setExistingControl},
    {text:syncTarget(active), existing:existingSync, toggle:setExistingSync},
  ];
  async function copy(value:string, label:string) {
    try {
      await navigator.clipboard.writeText(value);
      setNotice(label + " copied. Keep your token private.");
    } catch {
      setNotice("Clipboard unavailable. Use Show token and copy the text manually.");
    }
  }
  async function run(action:string, task:()=>Promise<void>) {
    setBusy(action);
    setError("");
    try { await task(); }
    catch (e) {
      const report = action === "status" ? setTransfer : setError;
      report(e instanceof Error && e.name === "TimeoutError"
        ? (action === "register" ? "Registration timed out. Check with an admin before registering again." : "The API timed out. Try again shortly.")
        : e instanceof Error ? e.message : "Could not reach the API.");
    } finally { setBusy(""); }
  }
  function connect() {
    const registering = mode === "new";
    void run(registering ? "register" : "connect", async () => {
      const result = registering
        ? await api("/auth/self-register", "", "POST", {
            display_name:name.trim(), alliance_id:alliance.trim(), invite_code:invite.trim() || undefined,
            battlelogs_shared:shared ? 1 : 0,
          })
        : await api("/auth/me", token.trim());
      const client = registering ? result : result.client;
      const key = registering ? String(result.api_key || "").trim() : token.trim();
      if (!key || !Number.isSafeInteger(client?.id) || client.id <= 0)
        throw Error("Use an individual player token for saved crews and transfers.");
      const player = String(client.display_name || (registering ? name.trim() : ""));
      setToken(key);
      setName(player);
      setShared(Number(client.battlelogs_shared ?? 1) !== 0);
      setInvite("");
      localStorage.setItem(TOKEN_KEY,key);
      if (player) localStorage.setItem(NAME_KEY,player);
      else localStorage.removeItem(NAME_KEY);
      setConnected(true);
    });
  }
  function disconnect() {
    localStorage.removeItem(TOKEN_KEY);
    localStorage.removeItem(NAME_KEY);
    setConnected(false); setMode("existing"); setToken(""); setName(""); setAlliance("");
    setTransfer(""); setError(""); setShow(false); setShared(true); setNotice("");
  }
  const sharing = <FormControlLabel control={<Switch checked={shared} disabled={!!busy}
    onChange={e=>setShared(e.target.checked)}/>} label="Share my battle logs with other players who have access"/>;
  const canConnect = mode === "new" ? name.trim().length >= 2 && !!alliance.trim() : !!token.trim();
  const actions = {display:"flex",flexWrap:"wrap",gap:1};
  const codeStyle = {m:0,p:1.5,bgcolor:"#101c2b",color:"#def3ff",borderRadius:1,
    whiteSpace:"pre-wrap",overflowWrap:"anywhere",fontSize:14,lineHeight:1.65};
  return <Frame title="Player Start">
    <Stack spacing={2.5} sx={{maxWidth:920,mx:"auto",py:2,overflowWrap:"anywhere"}}>
      <Box>
        <Typography variant="h4" component="h1" gutterBottom>Connect your game</Typography>
        <Typography color="text.secondary">Use one personal token for battle uploads and crew transfers.
          Already set up? Open <strong>Saved crews</strong> in the top bar or go to{" "}
          <Link component={RouterLink} to="/my-battles">My Battles</Link>.</Typography>
      </Box>
      <Step number={1} title={connected ? "Connected to the website" : "Get your personal token"}>
        {!connected ? <>
          <ToggleButtonGroup exclusive size="small" value={mode} disabled={!!busy}
            onChange={(_,v)=>{if(v){setMode(v);setError("");}}} aria-label="Account setup">
            <ToggleButton value="new">Register</ToggleButton>
            <ToggleButton value="existing">I have a token</ToggleButton>
          </ToggleButtonGroup>
          {mode === "new" ? <>
            <Typography>Register once with your in-game name and alliance tag. If you already upload battles,
              use the token from your mod settings instead.</Typography>
            <Stack direction={{xs:"column",sm:"row"}} spacing={1.5}>
              <TextField fullWidth label="Player name" inputProps={{maxLength:80}} required value={name}
                onChange={e=>setName(e.target.value)} disabled={!!busy}/>
              <TextField fullWidth label="Alliance tag or name" required inputProps={{maxLength:80}}
                value={alliance} onChange={e=>setAlliance(e.target.value)} disabled={!!busy}/>
              <TextField fullWidth label="Invite code" helperText="Only if required" value={invite}
                onChange={e=>setInvite(e.target.value)} disabled={!!busy}/>
            </Stack>
            {sharing}
          </> : <>
            <Typography>Use the token under <code>[sync.targets.alliance]</code> without the quotation marks.
              If you lost it, ask an admin for a replacement.</Typography>
            <TextField label="Personal token" type="password" autoComplete="off" value={token}
              onChange={e=>setToken(e.target.value)} disabled={!!busy}/>
          </>}
          <Typography color="text.secondary" variant="body2">Connecting saves this token in this browser.
            Only continue on a trusted device.</Typography>
          <Box><Button variant="contained" disabled={!!busy || !canConnect} onClick={connect}>
            {busy ? "Connecting…" : mode === "new" ? "Create token and connect" : "Verify and connect"}
          </Button></Box>
        </> : <>
          <Alert severity="success">Connected as {name || "an individual player"}. Your token is saved in this browser.
            Keep a private backup before clearing browser data.</Alert>
          <TextField label="Personal token" type={show ? "text" : "password"} value={active} InputProps={{readOnly:true}}/>
          <Box sx={actions}>
            <Button variant="outlined" startIcon={<ContentCopyIcon/>} onClick={()=>copy(active,"Token")}>Copy token</Button>
            <Button onClick={()=>setShow(!show)}>{show ? "Hide token" : "Show token"}</Button>
            <Button disabled={!!busy} onClick={disconnect}>Forget token on this device</Button>
          </Box>
          <Divider/>
          {sharing}
          <Box><Button disabled={!!busy} onClick={()=>run("sharing",async()=>{
            const result = await api("/auth/me/battlelog-sharing",active,"PATCH",{battlelogs_shared:shared ? 1 : 0});
            setShared(Number(result.battlelogs_shared)!==0);
            setNotice("Battle log sharing updated.");
          })}>Save sharing preference</Button></Box>
        </>}
        {error && busy !== "status" && <Alert severity="warning">{error}</Alert>}
      </Step>
      <Step number={2} title="Update the mod settings">
        <Typography>Close STFC. Use a PC mod build that supports website crews. Back up{" "}
          <code>community_patch_settings.toml</code> in the active mod folder and open it in a text editor.</Typography>
        <Typography>Find each heading below. If it already exists, turn on its switch and update the matching
          keys inside that section. Keep unrelated settings. If it is missing, leave the switch off and append
          the whole block at the end of the file.</Typography>
        {!connected && <Alert severity="info">Complete step 1 to copy settings with your personal token.</Alert>}
        {sections.map(({text,existing,toggle},i)=>{
          const [heading,...lines] = text.split("\n");
          const block = existing ? lines.join("\n") : text;
          return <Stack key={heading} spacing={1}>
            <FormControlLabel control={<Switch checked={existing} onChange={e=>toggle(e.target.checked)}/>}
              label={heading + " already exists"}/>
            <Box component="pre" sx={codeStyle}>{i===1 && (!active || !show)
              ? block.replace(/^token = .*$/m,'token = "<personal token>"') : block}</Box>
            <Box><Button startIcon={<ContentCopyIcon/>} disabled={!connected}
              onClick={()=>copy(block,heading)}>{existing ? "Copy settings only" : "Copy section"} {heading}</Button></Box>
          </Stack>;
        })}
        {connected && !existingControl && !existingSync && <Box><Button variant="contained"
          onClick={()=>copy(control+"\n\n"+syncTarget(active),"Both sections")}>Copy both sections</Button></Box>}
        <Typography variant="body2">The copy buttons include the real token in the sync section even when it is hidden.
          Avoid duplicate headings and keys. Save the file and restart STFC.</Typography>
      </Step>
      <Step number={3} title="Test uploads and crew transfers">
        <Typography>Fight a battle, then check <Link component={RouterLink} to="/my-battles">My Battles</Link> for the new log.
          An upload alone does not confirm that the mod can receive crews.</Typography>
        <Typography>In Crew Finder, use the save icon to name a crew. Open <strong>Saved crews</strong> in the top bar,
          choose <strong>Send to mod</strong>, then review the preset name and officers before confirming.</Typography>
        <Alert severity="warning">Only send when you are ready to replace preset Slot 1. Keep the game open.
          Once the mod receives the crew, press Save on Slot 1 within five minutes of sending, then apply the preset to your ship.
          Only one transfer can be pending at a time.</Alert>
        <Box sx={actions}>
          <Button variant="outlined" disabled={!active || !!busy} onClick={()=>run("status",async()=>{
            setTransfer("");
            const {request} = await api("/mod/crew-requests/latest",active);
            setTransfer(request ? request.preset_name + " — " + request.status + ". " +
              (transferLabels[request.status] || "Check the mod in game.") : "No transfer requests yet for this account.");
          })}>{busy==="status" ? "Checking…" : "Check latest transfer"}</Button>
          <Button component={RouterLink} to="/combatlog">Battle logs</Button>
          <Button component={RouterLink} to="/battle-stats">Battle stats</Button>
          <Button component={RouterLink} to="/ship-comparison">Ship comparison</Button>
        </Box>
        {transfer && <Alert severity="info">{transfer}</Alert>}
        <Typography variant="body2" color="text.secondary">If a crew stays queued, check that the website and mod use the same
          personal token, that website crews are enabled, and that the sync target is named alliance. The public server
          is battleapi.punkndrublic.us. Other players do not need to run a local API.</Typography>
      </Step>
      <Paper variant="outlined" sx={{p:2}}>
        <Stack spacing={1.5}>
          <Typography variant="h6">Resources and support</Typography>
          <Box sx={actions}>
            <Link href="https://startrekfleetcommand.com/">PC client</Link>
            <Link href="https://github.com/netniv/stfc-mod/releases">Community mod releases</Link>
            <Link href="https://github.com/punkindrublic02/toolbox.punkndrublic.us">Project README</Link>
            <Link component={RouterLink} to="/feedback">Feedback</Link>
          </Box>
          <Typography variant="body2">For optional MCP access, use <code>https://mcp.punkndrublic.us/mcp</code>.
            Self-registered tokens have read-only MCP access. Website crew transfers use your personal website token.</Typography>
          <Box><Button disabled={!active} onClick={()=>copy([
            "STFC_API_BASE_URL=https://battleapi.punkndrublic.us",
            "STFC_API_TOKEN="+active,
            "STFC_AUTH_HEADER=Authorization: Bearer "+active,
          ].join("\n"),"Private API settings")}>Copy private API settings</Button></Box>
          <Typography variant="body2">Use these settings only in a trusted API client. Never paste them in chat.</Typography>
          <Typography variant="body2">Contact support at{" "}
            <Link href="mailto:support@punkndrublic.us">support@punkndrublic.us</Link> with your player name,
            battle ID and transfer status. Never send your token or a screenshot of your TOML.</Typography>
        </Stack>
      </Paper>
    </Stack>
    <Snackbar open={!!notice} autoHideDuration={3500} onClose={()=>setNotice("")} message={notice}/>
  </Frame>;
}
