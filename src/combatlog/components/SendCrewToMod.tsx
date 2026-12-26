import * as React from "react";
import { Alert, Button, Dialog, DialogActions, DialogContent, DialogTitle, IconButton, Stack, TextField, Tooltip, Typography } from "@mui/material";
import SendIcon from "@mui/icons-material/Send";
import SaveIcon from "@mui/icons-material/Save";
import FolderOpenIcon from "@mui/icons-material/FolderOpen";
import DeleteIcon from "@mui/icons-material/Delete";

type Crew = { captain: any; bridge: any; below_deck?: any; below?: any };
type SavedCrew = { crew_id: string; name: string; player_id: string; crew: Crew };

function crewRequestError(error: unknown, fallback: string) {
    if (error instanceof Error && ["TimeoutError", "AbortError"].includes(error.name)) {
        return "Website API timed out. Delivery is not confirmed; check the transfer status before retrying.";
    }
    return error instanceof Error ? error.message : fallback;
}

export function SavedCrewsButton({base}: {base:string}) {
    const [session, setSession] = React.useState<string | null>(null);
    const close = () => setSession(null);
    return <>
        <Button color="inherit" size="small" startIcon={<FolderOpenIcon/>}
            sx={{flexShrink:0, whiteSpace:"nowrap"}}
            onClick={() => setSession(localStorage.getItem("stfcBattleAccessToken")?.trim() || "")}>
            Saved crews
        </Button>
        {session === "" && <Dialog open onClose={close}>
            <DialogTitle>Saved crews</DialogTitle>
            <DialogContent>Enter your individual access token on Player Start to view your crews.</DialogContent>
            <DialogActions><Button onClick={close}>Close</Button><Button href="/player-start">Player Start</Button></DialogActions>
        </Dialog>}
        {session && <SendCrewToMod base={base} token={session} onLibraryClose={close}/>}
    </>;
}

type TransferProps = {base:string; token:string} & (
    {crew:Crew; playerId?:string; name:string; valid?:boolean; onLibraryClose?:never} |
    {onLibraryClose:()=>void; crew?:never; playerId?:never; name?:never; valid?:never}
);
export function SendCrewToMod({ crew, playerId, token, base, name = "", valid = true, onLibraryClose }: TransferProps) {
    const [open, setOpen] = React.useState(false);
    const [sending, setSending] = React.useState(false);
    const [error, setError] = React.useState("");
    const [request, setRequest] = React.useState<any>(null);
    const [selected, setSelected] = React.useState<{crew:Crew; name:string; playerId?:string} | null>(null);
    const [saveOpen, setSaveOpen] = React.useState(false);
    const [savedName, setSavedName] = React.useState(name);
    const [libraryOpen, setLibraryOpen] = React.useState(false);
    const [savedCrews, setSavedCrews] = React.useState<SavedCrew[]>([]);
    const [libraryLoading, setLibraryLoading] = React.useState(false);
    const [deleteCrew, setDeleteCrew] = React.useState<SavedCrew | null>(null);
    const headers = { "Content-Type": "application/json", Authorization: "Bearer " + token };
    const transfer = selected ?? {crew, name, playerId};
    React.useEffect(() => { setRequest(null); setSelected(null); setSavedCrews([]); setOpen(false);
        setLibraryOpen(false); setSaveOpen(false); setError("");
        if (onLibraryClose) void loadLibrary(); }, [base, token]);
    async function personalPlayer(expected?: string) {
        let auth: Response;
        try {
            auth = await fetch(base + "/auth/me", { headers, signal: AbortSignal.timeout(10000) });
        } catch (error) {
            if (error instanceof Error && ["TimeoutError", "AbortError"].includes(error.name)) {
                throw Error("Website authentication timed out. No crew transfer was sent. Check that the website API is responding.");
            }
            throw error;
        }
        if (!auth.ok) throw Error("Website authentication failed");
        const client = (await auth.json()).client;
        if (!Number.isSafeInteger(client?.id) || client.id <= 0) throw Error("Use your individual website API token");
        const ownId = client.player_id;
        if (ownId && expected && String(expected) !== String(ownId)) throw Error("This crew belongs to a different player");
        return String(ownId || expected || "");
    }
    async function loadLibrary() {
        setLibraryOpen(true); setLibraryLoading(true); setError(""); setSavedCrews([]);
        if (onLibraryClose) {
            void fetch(base + "/mod/crew-requests/latest", {headers, signal:AbortSignal.timeout(5000)})
                .then(r=>r.ok ? r.json() : null).then(data=>{
                    if (data?.request) setRequest((current:any)=>current ?? data.request);
                }).catch(()=>{ /* The API also checks pending transfers on submission. */ });
        }
        try {
            const response = await fetch(base + "/mod/crews", {headers, signal:AbortSignal.timeout(10000)});
            const body = await response.json();
            if (!response.ok) throw Error(body.error || "Saved crews unavailable");
            setSavedCrews(body.crews);
        } catch(e) { setError(e instanceof Error ? e.message : "Saved crews unavailable"); }
        finally { setLibraryLoading(false); }
    }
    async function saveCrew() {
        setSending(true); setError("");
        try {
            await personalPlayer(playerId);
            const response = await fetch(base + "/mod/crews", {method:"POST", headers,
                signal:AbortSignal.timeout(10000), body:JSON.stringify({name:savedName,crew})});
            const body = await response.json();
            if (!response.ok) throw Error(body.error || "Could not save crew");
            setSaveOpen(false); await loadLibrary();
        } catch(e) { setError(e instanceof Error ? e.message : "Could not save crew"); }
        finally { setSending(false); }
    }
    async function removeCrew() {
        if (!deleteCrew) return;
        setSending(true); setError("");
        try {
            const response = await fetch(base + "/mod/crews/" + encodeURIComponent(deleteCrew.crew_id),
                {method:"DELETE",headers,signal:AbortSignal.timeout(10000)});
            if (!response.ok) throw Error("Could not delete crew");
            setDeleteCrew(null); await loadLibrary();
        } catch(e) { setError(e instanceof Error ? e.message : "Could not delete crew"); }
        finally { setSending(false); }
    }
    React.useEffect(() => {
        if (!request || !["queued", "delivered"].includes(request.status)) return;
        let cancelled = false;
        const timer = setInterval(async () => {
            try {
                const response = await fetch(base + "/mod/crew-requests/latest", {
                    headers: { Authorization: "Bearer " + token }, signal: AbortSignal.timeout(5000),
                });
                if (!response.ok) return;
                const next = (await response.json()).request;
                if (!cancelled && next?.request_id === request.request_id) setRequest(next);
            } catch { /* Keep the last known state on a temporary connection failure. */ }
        }, 3000);
        return () => { cancelled = true; clearInterval(timer); };
    }, [request?.request_id, request?.status, base, token]);
    async function send() {
        setSending(true); setError("");
        try {
            const ownId = await personalPlayer(transfer.playerId);
            const response = await fetch(base + "/mod/crew-requests", {
                method: "POST", headers, signal: AbortSignal.timeout(10000),
                body: JSON.stringify({ player_id: ownId, preset_name: transfer.name.trim().slice(0,80),
                    crew:transfer.crew, confirm_replace_slot1: true }),
            });
            const result = await response.json();
            if (!response.ok) throw Error(result.error || "Crew transfer rejected");
            setRequest(result.request); setOpen(false);
        } catch (e) { setError(crewRequestError(e, "Crew transfer failed")); }
        finally { setSending(false); }
    }
    const label = (value: any) => Array.isArray(value) ? value.map(v => typeof v === "string" ? v : v.name || v.id).join(" · ") :
        typeof value === "object" && value ? value.name || value.id : value;
    const status = request && <Alert severity={request.status === "rejected" || request.status === "expired" ? "warning" : "info"}>
            {request.status === "queued" ? "Queued for your mod" : request.status === "delivered" ? "Received by mod; awaiting in-game Save on preset Slot 1" :
             request.status === "submitted" ? "Submitted to the game. Native save confirmation is still required." : request.reason || request.status}
        </Alert>;
    const closeLibrary = () => {
        if (sending) return;
        setLibraryOpen(false);
        onLibraryClose?.();
    };
    return <Stack spacing={1} sx={{mt:onLibraryClose ? 0 : 1}}>
        {!onLibraryClose && <>
        <Stack direction="row" spacing={0.5} alignItems="center" useFlexGap flexWrap="wrap">
        <Button size="small" startIcon={<SendIcon/>} disabled={!valid || !token || sending || ["queued","delivered"].includes(request?.status)}
            onClick={() => { setSelected(null); setOpen(true); setError(""); }}>Send crew to mod</Button>
        <Tooltip title="Save crew"><span><IconButton aria-label="Save crew" disabled={!valid || !token || sending}
            onClick={() => {setSavedName(name.slice(0,80));setSaveOpen(true);setError("");}}><SaveIcon/></IconButton></span></Tooltip>
        <Tooltip title="Saved crews"><span><IconButton aria-label="Saved crews" disabled={!token || sending}
            onClick={() => void loadLibrary()}><FolderOpenIcon/></IconButton></span></Tooltip>
        </Stack>
        {status}</>}
        <Dialog open={open} onClose={() => !sending && setOpen(false)} fullWidth maxWidth="sm">
            <DialogTitle>Replace preset Slot 1?</DialogTitle>
            <DialogContent><Stack spacing={1}>
                {selected ? <TextField label="Preset name" value={selected.name} size="small" autoFocus
                    sx={{mt:1}} inputProps={{maxLength:80}} disabled={sending}
                    helperText="Only the in-game preset name changes. Your saved crew keeps its name."
                    onChange={e=>setSelected({...selected,name:e.target.value})}/> :
                    <Typography>{transfer.name}</Typography>}
                <Typography>Captain: {label(transfer.crew?.captain)}</Typography>
                <Typography>Bridge: {label(transfer.crew?.bridge)}</Typography>
                <Typography>Below decks: {label(transfer.crew?.below_deck ?? transfer.crew?.below) || "None"}</Typography>
                <Alert severity="warning">This request expires in five minutes. Pressing Save on native preset Slot 1 will replace that preset with this crew. Other presets stay unchanged.</Alert>
                {error && <Alert severity="error">{error}</Alert>}
            </Stack></DialogContent>
            <DialogActions><Button onClick={() => setOpen(false)} disabled={sending}>Cancel</Button>
                <Button onClick={send} disabled={sending || !transfer.name.trim()} startIcon={<SendIcon/>}>{sending ? "Sending" : "Confirm transfer"}</Button></DialogActions>
        </Dialog>
        {crew && <Dialog open={saveOpen} onClose={() => !sending && setSaveOpen(false)} fullWidth maxWidth="sm">
            <DialogTitle>Save crew</DialogTitle>
            <DialogContent><Stack spacing={2} sx={{pt:1}}>
                <TextField label="Crew name" value={savedName} onChange={e=>setSavedName(e.target.value)} inputProps={{maxLength:80}} autoFocus/>
                <Typography>Captain: {label(crew.captain)}</Typography>
                <Typography>Bridge: {label(crew.bridge)}</Typography>
                <Typography>Below decks: {label(crew.below_deck ?? crew.below) || "None"}</Typography>
                {error && <Alert severity="error">{error}</Alert>}
            </Stack></DialogContent>
            <DialogActions><Button onClick={()=>setSaveOpen(false)} disabled={sending}>Cancel</Button>
                <Button startIcon={<SaveIcon/>} disabled={sending || !savedName.trim()} onClick={()=>void saveCrew()}>Save</Button></DialogActions>
        </Dialog>}
        <Dialog open={libraryOpen} onClose={closeLibrary} fullWidth maxWidth="sm">
            <DialogTitle>Saved crews</DialogTitle>
            <DialogContent><Stack spacing={2}>
                {onLibraryClose && status}

                {error && <Alert severity="error" action={<Button onClick={()=>void loadLibrary()}>Retry</Button>}>{error}</Alert>}
                {libraryLoading ? <Typography>Loading crews...</Typography> : !savedCrews.length ? <Typography>No saved crews.</Typography> :
                 savedCrews.map(saved=><Stack key={saved.crew_id} spacing={0.5} sx={{borderBottom:1,borderColor:"divider",pb:1.5,overflowWrap:"anywhere"}}>
                    <Typography variant="subtitle1">{saved.name}</Typography>
                    <Typography variant="body2">Captain: {label(saved.crew.captain)}</Typography>
                    <Typography variant="body2">Bridge: {label(saved.crew.bridge)}</Typography>
                    <Typography variant="body2">Below decks: {label(saved.crew.below_deck) || "None"}</Typography>
                    <Stack direction="row" justifyContent="space-between">
                        <Button startIcon={<SendIcon/>} disabled={sending || ["queued","delivered"].includes(request?.status)} onClick={()=>{
                            setSelected({crew:saved.crew,name:saved.name,playerId:saved.player_id});if (!onLibraryClose) setLibraryOpen(false);setError("");setOpen(true);
                        }}>Send to mod</Button>
                        <Tooltip title="Delete crew"><IconButton aria-label={"Delete " + saved.name} disabled={sending}
                            onClick={()=>setDeleteCrew(saved)}><DeleteIcon/></IconButton></Tooltip>
                    </Stack>
                 </Stack>)}
            </Stack></DialogContent><DialogActions><Button onClick={closeLibrary} disabled={sending}>Close</Button></DialogActions>
        </Dialog>
        <Dialog open={Boolean(deleteCrew)} onClose={()=>!sending && setDeleteCrew(null)}>
            <DialogTitle>Delete saved crew?</DialogTitle><DialogContent><Typography>{deleteCrew?.name}</Typography>
                {error && <Alert severity="error">{error}</Alert>}</DialogContent>
            <DialogActions><Button onClick={()=>setDeleteCrew(null)} disabled={sending}>Cancel</Button>
                <Button color="error" startIcon={<DeleteIcon/>} disabled={sending} onClick={()=>void removeCrew()}>Delete</Button></DialogActions>
        </Dialog>
    </Stack>;
}
