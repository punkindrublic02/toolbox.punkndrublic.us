import * as React from "react";
import {
  Alert, Box, Checkbox, Chip, Link, MenuItem, Stack, Table, TableBody,
  TableCell, TableContainer, TableHead, TableRow, TextField, Typography,
} from "@mui/material";
import { Frame } from "../components/Frame";
import { currentHavenPercent, havenBuildings, HavenSelection } from "../util/haven";

const storageKey = "stfc-haven-buildings-v1";
const categories = ["All", "Economy", "Progression", "Ship", "Combat"] as const;

function readSelections(): Record<string, HavenSelection> {
  try {
    const saved = JSON.parse(localStorage.getItem(storageKey) || "{}");
    if (!saved || typeof saved !== "object") return {};
    return Object.fromEntries(
      havenBuildings.map((building) => {
        const item = saved[building.name];
        const level = Number(item?.level);
        return [building.name, {
          deployed: item?.deployed === true,
          level: Number.isInteger(level) ? Math.max(1, Math.min(10, level)) : 1,
        }];
      }),
    );
  } catch {
    return {};
  }
}

export function Haven() {
  const [category, setCategory] = React.useState<(typeof categories)[number]>("All");
  const [search, setSearch] = React.useState("");
  const [selections, setSelections] = React.useState(readSelections);

  React.useEffect(() => {
    localStorage.setItem(storageKey, JSON.stringify(selections));
  }, [selections]);

  const update = (name: string, patch: Partial<HavenSelection>) => {
    setSelections((current) => ({
      ...current,
      [name]: {
        deployed: current[name]?.deployed ?? false,
        level: current[name]?.level ?? 1,
        ...patch,
      },
    }));
  };
  const visible = havenBuildings.filter((building) =>
    (category === "All" || building.category === category)
    && `${building.name} ${building.effect} ${building.appliesTo}`.toLowerCase().includes(search.toLowerCase().trim()),
  );
  const deployed = havenBuildings.filter((building) => selections[building.name]?.deployed);

  return (
    <Frame title="Haven">
      <Stack spacing={2.5}>
        <Box sx={{ display: "flex", gap: 2, alignItems: "center", justifyContent: "space-between", flexWrap: "wrap" }}>
          <Box>
            <Typography variant="h5">Haven buildings and boosts</Typography>
            <Typography color="text.secondary" variant="body2">
              Ops 61+ planetary base. Build the Iconian Hub on your station to unlock Haven.
            </Typography>
            <Typography color="text.secondary" variant="caption">
              Featured buff buildings published for Update 95. The Haven catalog includes additional structures.
            </Typography>
          </Box>
          <Chip color="secondary" label={`${deployed.length} deployed in this browser`} />
        </Box>

        <Alert severity="info" variant="outlined">
          The Iconian Gateway generates Resonance Charges and unlocks store buildings as it reaches level 10. Environmental Stabilizers generate charges and clear fog. Buffs and Frontier Prestige count only while a building is deployed. For duplicates, only the highest-level deployed copy of each type counts.
        </Alert>
        <Typography variant="body2" color="text.secondary">
          Build or upgrade a buff structure, deploy it on cleared Haven ground, then its account-wide bonus applies. Common structures are decorative and do not grant buffs. Uncommon, Rare, and Epic structures scale to level 10.
        </Typography>

        <Box sx={{ display: "flex", gap: 1.5, flexWrap: "wrap" }}>
          <TextField label="Find building or boost" size="small" value={search} onChange={(event) => setSearch(event.target.value)} sx={{ minWidth: 240, flex: "1 1 240px" }} />
          <TextField label="Category" size="small" select value={category} onChange={(event) => setCategory(event.target.value as typeof category)} sx={{ minWidth: 165 }}>
            {categories.map((item) => <MenuItem key={item} value={item}>{item}</MenuItem>)}
          </TextField>
        </Box>

        <Box sx={{ borderTop: 1, borderColor: "divider" }}>
          <TableContainer sx={{ overflowX: "auto" }}>
            <Table size="small" sx={{ minWidth: 720 }}>
              <TableHead>
                <TableRow>
                  <TableCell>My Haven</TableCell>
                  <TableCell>Building</TableCell>
                  <TableCell>Boost</TableCell>
                  <TableCell>Applies to</TableCell>
                  <TableCell align="right">Max at level 10</TableCell>
                  <TableCell align="right">My level</TableCell>
                </TableRow>
              </TableHead>
              <TableBody>
                {visible.map((building) => {
                  const selected = selections[building.name];
                  const current = currentHavenPercent(building, selected);
                  return (
                    <TableRow key={building.name} selected={selected?.deployed || false}>
                      <TableCell padding="checkbox">
                        <Checkbox checked={selected?.deployed || false} onChange={(event) => update(building.name, { deployed: event.target.checked })} inputProps={{ "aria-label": `Deployed ${building.name}` }} />
                      </TableCell>
                      <TableCell sx={{ minWidth: 165 }}>
                        <Typography variant="body2" fontWeight={700}>{building.name}</Typography>
                        <Typography variant="caption" color="text.secondary">{building.rarity} · {building.category}</Typography>
                        {building.note && <Typography variant="caption" display="block" color="text.secondary">{building.note}</Typography>}
                      </TableCell>
                      <TableCell>{building.effect}</TableCell>
                      <TableCell>{building.appliesTo}</TableCell>
                      <TableCell align="right" sx={{ whiteSpace: "nowrap" }}>+{building.maxPercent.toLocaleString()}%</TableCell>
                      <TableCell align="right">
                        <TextField select size="small" value={selected?.level || 1} onChange={(event) => update(building.name, { level: Number(event.target.value) })} inputProps={{ "aria-label": `${building.name} level` }} sx={{ width: 76 }}>
                          {Array.from({ length: 10 }, (_, index) => <MenuItem key={index + 1} value={index + 1}>{index + 1}</MenuItem>)}
                        </TextField>
                        {current !== null && <Typography variant="caption" display="block" color="success.main">Current +{current.toLocaleString()}%</Typography>}
                      </TableCell>
                    </TableRow>
                  );
                })}
              </TableBody>
            </Table>
          </TableContainer>
          {!visible.length && <Typography color="text.secondary" sx={{ py: 3 }}>No buildings match this filter.</Typography>}
        </Box>

        <Alert severity="warning" variant="outlined">
          The listed percentages are the published level 10 maximums, not your current bonus. The full per-level values are published for the Klingon Opera House only; its current value appears when you mark it deployed. Your selections stay in this browser and are not read from your game account. Cost efficiency is a cost modifier, not a direct discount percentage. Combat boosts can affect battle comparisons, but this page does not add them to battle predictions automatically.
        </Alert>
        <Typography variant="body2" color="text.secondary">
          Sources: <Link href="https://startrekfleetcommand.com/news/update-95-feature-highlight-haven/" target="_blank" rel="noopener noreferrer">Official Haven building list</Link>
          {" · "}<Link href="https://startrekfleetcommand.com/news/patch-notes-update-95-haven/" target="_blank" rel="noopener noreferrer">Update 95 rules</Link>
          {" · "}<Link href="https://stfc.space/planetary_base" target="_blank" rel="noopener noreferrer">STFC Space Haven catalog</Link>
        </Typography>
      </Stack>
    </Frame>
  );
}
