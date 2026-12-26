import * as React from "react";
import {
    Alert,
    Autocomplete,
    Box,
    Button,
    Chip,
    CircularProgress,
    Divider,
    MenuItem,
    Paper,
    Stack,
    TextField,
    Typography,
} from "@mui/material";
import SendIcon from "@mui/icons-material/Send";
import SmartToyIcon from "@mui/icons-material/SmartToy";
import { Link as RouterLink } from "react-router-dom";
import { useQuery } from "@tanstack/react-query";

import { Frame } from "../components/Frame";
import { LOCAL_SYNC_BASE_URL } from "../localSyncBase";
import {
    GameData,
    lookupTranslation,
} from "../combatlog/util/gameData";
import {
    HostileDetail,
    ShipDetail,
} from "../util/gameData";

type EncounterType =
    | "all"
    | "hostile"
    | "armada"
    | "solo-armada"
    | "outpost"
    | "pvp";

type ShipOption = {
    id: number;
    label: string;
    name: string;
    grade: number;
    rarity: unknown;
};

type HostileOption = {
    id: number;
    label: string;
    name: string;
    level: number;
    strength: number;
    detail: HostileDetail;
};

function formatNumber(value: unknown, digits = 1) {
    if (value == null) return "—";
    const number = Number(value);

    if (!Number.isFinite(number)) return "n/a";

    const absolute = Math.abs(number);

    if (absolute >= 1_000_000_000_000) {
        return `${(number / 1_000_000_000_000).toFixed(digits)}T`;
    }

    if (absolute >= 1_000_000_000) {
        return `${(number / 1_000_000_000).toFixed(digits)}B`;
    }

    if (absolute >= 1_000_000) {
        return `${(number / 1_000_000).toFixed(digits)}M`;
    }

    if (absolute >= 1_000) {
        return `${(number / 1_000).toFixed(digits)}K`;
    }

    return number.toFixed(digits);
}

function buildShipOptions(
    data: GameData,
): ShipOption[] {
    return Object.values(data.ship)
        .map((ship) => {
            const name = shipNameFromDetail(
                ship,
                data,
            );

            return {
                id: ship.id,
                label: `G${ship.grade} ${ship.rarity} ${name}`,
                name,
                grade: ship.grade,
                rarity: ship.rarity,
            };
        })
        .sort((left, right) => {
            const gradeOrder =
                right.grade - left.grade;

            if (gradeOrder !== 0) {
                return gradeOrder;
            }

            const rarityOrder =
                rarityToNumber(right.rarity) -
                rarityToNumber(left.rarity);

            if (rarityOrder !== 0) {
                return rarityOrder;
            }

            return left.name.localeCompare(
                right.name,
            );
        });
}

function buildHostileOptions(
    data: GameData,
): HostileOption[] {
    return Object.values(data.hostile)
        .map((hostile) => {
            const name =
                lookupTranslation(
                    data.translations.ships,
                    hostile.loca_id,
                    "ship_name",
                ) ||
                lookupTranslation(
                    data.translations.officer_names,
                    hostile.loca_id,
                    "officer_name",
                ) ||
                `Hostile ${hostile.id}`;

            return {
                id: hostile.id,
                name,
                level: hostile.level,
                strength: hostile.strength,

                label:
                    `L${hostile.level} ${name} ` +
                    `(${formatNumber(hostile.strength, 1)})`,

                detail: hostile,
            };
        })
        .sort((left, right) => {
            const nameOrder =
                left.name.localeCompare(right.name);

            return (
                nameOrder ||
                left.level - right.level
            );
        });
}

function shipNameFromDetail(
    ship: ShipDetail,
    data: GameData,
) {
    return (
        lookupTranslation(
            data.translations.ships,
            ship.loca_id,
            "ship_name",
        ) || `Ship ${ship.id}`
    );
}

function rarityToNumber(
    rarity: unknown,
) {
    switch (rarity) {
        case "Common":
            return 0;

        case "Uncommon":
            return 1;

        case "Rare":
            return 2;

        case "Epic":
            return 3;

        default:
            return 0;
    }
}

export function StfcAiAssist() {
    const [encounter, setEncounter] =
        React.useState<EncounterType>("hostile");

    const [selectedShip, setSelectedShip] =
        React.useState<ShipOption | null>(null);

    const [
        selectedTarget,
        setSelectedTarget,
    ] =
        React.useState<HostileOption | null>(
            null,
        );

    const [question, setQuestion] =
        React.useState(
            "Which observed crew looks best for this target, and what should I test next?",
        );

    const gameData = useQuery({
        queryKey: ["game-data"],

        queryFn: async () => {
            const response = await fetch(
                "/data/game-data/all.json",
            );

            if (!response.ok) {
                throw new Error(
                    `Could not load game data: ${response.status}`,
                );
            }

            return (
                await response.json()
            ) as GameData;
        },

        staleTime: 10 * 60 * 1000,
    });

    const shipOptions = React.useMemo(
        () =>
            gameData.data
                ? buildShipOptions(gameData.data)
                : [],
        [gameData.data],
    );

    const hostileOptions = React.useMemo(
        () =>
            gameData.data
                ? buildHostileOptions(gameData.data)
                : [],
        [gameData.data],
    );

    const token = localStorage.getItem("stfcBattleAccessToken")?.trim();
    const [scope,setScope] = React.useState(token ? "mine" : "shared");
    const [goal,setGoal] = React.useState("rounds");
    const [busy,setBusy] = React.useState(false);
    const [error,setError] = React.useState("");
    const [result,setResult] = React.useState<{answer:string;source:string;evidence:Evidence[]}|null>(null);
    const ready = !!(selectedTarget || selectedShip) && !!question.trim() && !busy;
    async function ask() {
        if (!ready) return;
        setBusy(true); setResult(null); setError("");
        try {
            const response = await fetch(LOCAL_SYNC_BASE_URL+"/ai/stfc-ai-assist", {
                method:"POST",signal:AbortSignal.timeout(78000),
                headers:{"Content-Type":"application/json",...(scope==="mine" && token ? {Authorization:"Bearer "+token} : {})},
                body:JSON.stringify({feature:"crew-evidence-v2",question:question.trim(),context:{filters:{
                    encounter,scope,goal,ship:selectedShip?.name,target:selectedTarget?.name,level:selectedTarget?.level,
                }}}),
            });
            const body=await response.json().catch(()=>null);
            if (!response.ok) throw Error(body?.error || "Battle analysis is unavailable. Try again shortly.");
            if (!Array.isArray(body?.evidence)) throw Error("The API did not return supporting battle results. No recommendation is available.");
            setResult(body);
        } catch(e) {
            setError(e instanceof Error && e.name==="TimeoutError" ? "Analysis timed out. Try a more specific ship and hostile." :
                e instanceof Error ? e.message : "Analysis failed.");
        } finally { setBusy(false); }
    }
    function clear() { setResult(null); setError(""); }
    const rows=result?.evidence || [];
    return <Frame title="Battle AI">
        <Stack spacing={2} sx={{maxWidth:1060,mx:"auto"}}>
            <Box>
                <Typography variant="h4" component="h1">Compare crews with Battle AI</Typography>
                <Typography color="text.secondary">Select a ship or hostile to search the last 60 days of scored battles.
                    The filters choose the records. Your question guides the explanation.</Typography>
            </Box>
            <Paper variant="outlined" sx={{p:{xs:1.5,sm:2.5}}}>
                <Stack spacing={2}>
                    <Stack direction={{xs:"column",sm:"row"}} spacing={1.5}>
                        <TextField fullWidth select label="Battle source" value={scope} disabled={busy}
                          onChange={e=>{clear();setScope(e.target.value);}}>
                            <MenuItem value="shared">Shared uploads</MenuItem>
                            <MenuItem value="mine" disabled={!token}>My uploads</MenuItem>
                        </TextField>
                        <TextField fullWidth select label="Encounter" value={encounter} disabled={busy}
                          onChange={e=>{clear();setEncounter(e.target.value as EncounterType);setSelectedTarget(null);}}>
                            {Object.entries({hostile:"Hostile",armada:"Armada","solo-armada":"Solo armada",outpost:"Outpost",pvp:"PvP",all:"All encounters"})
                              .map(([key,label])=><MenuItem key={key} value={key}>{label}</MenuItem>)}
                        </TextField>
                        <TextField fullWidth select label="Goal" value={goal} disabled={busy}
                          onChange={e=>{clear();setGoal(e.target.value);}}>
                            <MenuItem value="rounds">Fewer rounds</MenuItem>
                            <MenuItem value="hull">Less hull loss</MenuItem>
                            <MenuItem value="damage">More damage per round</MenuItem>
                        </TextField>
                    </Stack>
                    {!token && <Box><Button component={RouterLink} to="/player-start">Connect your account to compare your own uploads</Button></Box>}
                    {gameData.isError && <Alert severity="warning" action={<Button onClick={()=>void gameData.refetch()}>Retry</Button>}>Ship catalog unavailable.</Alert>}
                    <Stack direction={{xs:"column",md:"row"}} spacing={1.5}>
                        <Autocomplete fullWidth disabled={busy} value={selectedShip} options={shipOptions}
                            filterOptions={matchOptions} loading={gameData.isFetching}
                            onChange={(_,v)=>{clear();setSelectedShip(v);}}
                            renderInput={params=><TextField {...params} label="Player ship"/>}/>
                        {encounter!=="pvp" && <Autocomplete fullWidth disabled={busy} value={selectedTarget} options={hostileOptions}
                            filterOptions={matchOptions} loading={gameData.isFetching}
                            onChange={(_,v)=>{clear();setSelectedTarget(v);}}
                            renderInput={params=><TextField {...params} label="Hostile and level" placeholder="Search Polaron 72"/>}/>}
                    </Stack>
                    <TextField multiline minRows={2} label="Ask about these battles" value={question} disabled={busy}
                        inputProps={{maxLength:500}} onChange={e=>{clear();setQuestion(e.target.value);}}
                        onKeyDown={e=>{if(e.ctrlKey && e.key==="Enter")void ask();}}/>
                    <Box sx={{display:"flex",gap:1,flexWrap:"wrap",alignItems:"center"}}>
                        <Button variant="contained" startIcon={busy?<CircularProgress size={16}/>:<SendIcon/>} disabled={!ready}
                            onClick={()=>void ask()}>{busy?"Comparing battles…":"Analyze crews"}</Button>
                        <Button disabled={busy} onClick={()=>{clear();setSelectedShip(null);setSelectedTarget(null);setQuestion("");}}>Clear</Button>
                    </Box>
                </Stack>
            </Paper>
            {error && <Alert severity="error">{error}</Alert>}
            {result && <Paper variant="outlined" sx={{p:2}}>
                <Stack spacing={1}>
                    <Stack direction="row" alignItems="center" spacing={1}>
                        <SmartToyIcon color="primary"/>
                        <Typography variant="h6">{result.source==="ai-guided"?"AI-guided comparison":"Database results"}</Typography>
                    </Stack>
                    <Typography sx={{whiteSpace:"pre-wrap",overflowWrap:"anywhere"}}>{result.answer}</Typography>
                </Stack>
            </Paper>}
            {!!rows.length && <>
                <Typography variant="h6">Observed results · {rows[0].sample_size} ship records</Typography>
                <Typography color="text.secondary" variant="body2">Up to 12 setups from the latest 1,000 matching ship records.
                    Setups with a surviving kill come first. Within each group, we prioritize three or more records, the surviving kill rate, then your goal.
                    Averages include losses. Compare the same ship, level and target. Boosts, fleet support and partial targets can affect results.</Typography>
                {rows.map((row,i)=><Paper key={i} variant="outlined" sx={{p:2,overflowWrap:"anywhere"}}>
                    <Stack spacing={1}>
                        <Typography variant="subtitle1">Setup {i+1} · {row.ship} L{row.ship_level} vs {row.target} L{row.level} · {row.mode}</Typography>
                        <Typography><strong>Captain</strong> {row.captain}</Typography>
                        <Typography variant="body2">Bridge · {row.bridge}</Typography>
                        <Typography variant="body2">Below deck · {row.below || "Not recorded"}</Typography>
                        <Divider/>
                        <Box sx={{display:"flex",gap:1,flexWrap:"wrap"}}>
                            <Chip label={row.survived_kills+" / "+row.runs+" survived with opponent destroyed"}/>
                            <Chip label={row.rounds+" rounds"}/>
                            <Chip label={formatNumber(row.hull)+" hull lost"}/>
                            <Chip label={formatNumber(row.damage)+" damage/round"}/>
                            <Chip label={row.crit_pct==null?"Crit rate unknown":row.crit_pct+"% crit"}/>
                            {row.runs<3 && <Chip color="warning" label="Limited sample"/>}
                        </Box>
                        {scope==="mine" && <Box><Button component={RouterLink} to={"/combatlog/"+row.latest}>Inspect latest battle #{row.latest}</Button></Box>}
                    </Stack>
                </Paper>)}
            </>}
        </Stack>
    </Frame>;
}

type Evidence = {
    ship:string;ship_level:number;target:string;level:number;mode:string;captain:string;bridge:string;
    below:string;survived_kills:number;runs:number;rounds:number;hull:number|null;damage:number|null;
    crit_pct:number|null;latest:number;sample_size:number;
};
function matchOptions<T extends {label:string}>(options:T[],state:{inputValue:string}) {
    const words=state.inputValue.toLowerCase().trim().split(/\s+/);
    return options.filter(item=>words.every(word=>item.label.toLowerCase().includes(word))).slice(0,100);
}
