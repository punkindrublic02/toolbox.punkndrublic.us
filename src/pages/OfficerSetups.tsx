import * as React from "react";
import { useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import {
  Alert,
  Autocomplete,
  Box,
  Button,
  Chip,
  CircularProgress,
  Divider,
  FormControl,
  InputLabel,
  MenuItem,
  Paper,
  Select,
  Stack,
  Tab,
  Tabs,
  TextField,
  Typography,
} from "@mui/material";
import ContentCopyIcon from "@mui/icons-material/ContentCopy";
import FilterAltIcon from "@mui/icons-material/FilterAlt";

import { Frame } from "../components/Frame";
import { GameAssetAvatar } from "../components/GameAssetAvatar";
import { LOCAL_SYNC_BASE_URL } from "../combatlog/components/CombatLog";
import { GameData, lookupTranslation } from "../combatlog/util/gameData";
import { resolveOfficerAsset, resolveShipAsset } from "../util/gameAssets";

type CrewSetup = {
  id: string;
  group: string;
  title: string;
  encounter: string;
  ship?: string;
  ships?: string[];
  schedule?: string;
  bridge: string[];
  captain?: string | null;
  swaps?: string[];
  belowDeck?: string[];
  tech?: string[];
  boosts?: string[];
  focus?: string[];
  avoid?: string[];
  banned?: string[];
  notes?: string[];
  source?: string;
};

const setupGroups = [
  "Build Finder",
  "Outposts",
  "VGER Challenge",
  "Borg Solomadas",
  "Conqueror Borg",
  "Training Drones",
];

type EncounterMode = "hostile" | "solo-armada" | "armada" | "outpost";

type HostileOption = {
  id: number;
  label: string;
  name: string;
  level: number;
  strength: number;
  shipType: number;
  searchText: string;
};

type ObservedCrewResult = {
  encounter_type?: string | null;
  encounter_family?: string | null;
  target_family?: string | null;
  solo_or_group?: string | null;
  ship_name?: string | null;
  ship_level?: number | null;
  fleet_grade?: number | null;
  opponent_name?: string | null;
  opponent_ship_name?: string | null;
  target_level?: number | null;
  captain?: string | null;
  bridge_officers?: string | null;
  below_deck_officers?: string | null;
  battles: number;
  player_count?: number | null;
  first_seen?: string | null;
  last_seen?: string | null;
  avg_rounds?: number | null;
  avg_damage_dealt_per_round?: number | null;
  avg_damage_taken_per_round?: number | null;
  avg_damage_exchange_ratio?: number | null;
  avg_overall_mitigation_pct?: number | null;
  avg_crit_rate_dealt?: number | null;
  avg_hull_repair_per_round?: number | null;
  avg_net_hull_damage_after_repairs?: number | null;
  avg_encounter_score?: number | null;
  score_basis?: string | null;
};

type ObservedResponse = {
  count: number;
  results: ObservedCrewResult[];
};

const crewSetups: CrewSetup[] = [
  {
    id: "outpost-activators",
    group: "Outposts",
    title: "Outpost & retaliation attackers - officers that activate",
    encounter: "Outposts",
    bridge: [
      "Five of Eleven",
      "Gabriel Lorca",
      "Philipa Georgiou",
      "TOS James T Kirk",
      "Ba'el",
      "Martok",
      "Gowron",
      "Khan",
      "Kirk",
      "Nero",
      "Gorkon",
      "Harcourt Fenton Mudd",
      "TMP Hikaru Sulu",
      "One of Eleven",
      "Ash Tyler",
      "Tal",
      "D'jaoki",
      "Alexander Marcus",
      "Charvanek",
      "Kang",
      "Kerla",
      "Spock",
      "Uhura",
      "Chang",
      "Yuki",
      "Eurydice",
      "TMP Uhura",
      "Pike",
      "TNG Picard",
      "TNG Data",
      "Ent-E Riker",
      "Ent-E Picard",
      "Harry Mudd",
      "Zhou",
      "TOS Hikaru Sulu",
      "Phlox",
      "Jonathan Archer",
      "Trip Tucker",
      "TOS Leonard McCoy",
      "VGER Ilia",
    ],
    captain: null,
    belowDeck: [
      "SNW D'chok",
      "SNW Scotty",
      "SNW Black Ops Chapel",
      "WoK Joachim",
      "SNW Pelia",
      "SNW Hemmer",
      "Odo",
      "PIC Hugh",
      "The Doctor",
      "Tendi",
      "Badgey",
      "Boimler",
      "Mariner",
      "Rutherford",
    ],
    focus: ["Hull Breach", "Burn", "Morale", "Critical Chance", "Officer abilities that activate on outpost attacks"],
    notes: [
      "Reference sheet for outpost and retaliation attackers. Officers marked (c) in the source are captain-only; (o) means officer ability only; CC% means critical chance. Red names are hull breach, yellow/orange are burn, blue are morale.",
    ],
    source: "BlueMandalorian, STFC Community & Crew, Feb 4, 2026",
  },
  {
    id: "outpost-lorca-five-khan",
    group: "Outposts",
    title: "Hull breach pressure - Lorca / Five / Khan",
    encounter: "Outposts",
    bridge: ["Gabriel Lorca", "Five of Eleven", "Khan"],
    belowDeck: ["SNW D'chok", "SNW Scotty", "SNW Black Ops Chapel", "WoK Joachim", "SNW Pelia", "PIC Hugh"],
    focus: ["Hull Breach", "Critical Chance", "Critical Damage", "Fast shield-to-hull pressure"],
    notes: ["Use when the goal is to force hull breach and capitalize with crit pressure. This is one of the highlighted current-crew patterns from the source sheet."],
    source: "BlueMandalorian, STFC Community & Crew, Feb 4, 2026",
  },
  {
    id: "outpost-pike-five-tyler",
    group: "Outposts",
    title: "Pike activator - Pike / Five / Ash Tyler",
    encounter: "Outposts",
    bridge: ["Pike", "Five of Eleven", "Ash Tyler"],
    belowDeck: ["SNW D'chok", "SNW Scotty", "SNW Black Ops Chapel", "WoK Joachim", "SNW Pelia", "The Doctor"],
    focus: ["Bridge officer activation", "Damage pressure", "Outpost attacks"],
    notes: ["Pike is captain-only on the source sheet. This setup is for outpost/retaliation use where Pike activation is the driver."],
    source: "BlueMandalorian, STFC Community & Crew, Feb 4, 2026",
  },
  {
    id: "outpost-georgiou-five-tyler",
    group: "Outposts",
    title: "Burn pressure - Georgiou / Five / Ash Tyler",
    encounter: "Outposts",
    bridge: ["Philipa Georgiou", "Five of Eleven", "Ash Tyler"],
    belowDeck: ["SNW Scotty", "SNW Black Ops Chapel", "WoK Joachim", "SNW Pelia", "Odo", "PIC Hugh"],
    focus: ["Burn", "Officer ability activation", "Sustained damage"],
    notes: ["Georgiou is marked officer-ability-only on the source sheet. Good search target when users ask for burn outpost crews."],
    source: "BlueMandalorian, STFC Community & Crew, Feb 4, 2026",
  },
  {
    id: "outpost-kirk-five-morale",
    group: "Outposts",
    title: "Morale pressure - Kirk / Five / TOS James T Kirk",
    encounter: "Outposts",
    bridge: ["Kirk", "Five of Eleven", "TOS James T Kirk"],
    belowDeck: ["SNW D'chok", "SNW Scotty", "WoK Joachim", "PIC Hugh", "The Doctor", "Boimler"],
    focus: ["Morale", "Officer ability activation", "Crew support"],
    notes: ["TOS James T Kirk is marked officer-ability-only in the source sheet. Blue entries in the sheet indicate morale-oriented options."],
    source: "BlueMandalorian, STFC Community & Crew, Feb 4, 2026",
  },
  {
    id: "outpost-gorkon-five-kirk",
    group: "Outposts",
    title: "Critical chance pressure - Gorkon / Five / Kirk",
    encounter: "Outposts",
    bridge: ["Gorkon", "Five of Eleven", "Kirk"],
    belowDeck: ["SNW D'chok", "SNW Black Ops Chapel", "WoK Joachim", "PIC Hugh", "Badgey", "Mariner"],
    focus: ["Critical Chance", "Hull Breach", "Retaliation attacks"],
    notes: ["Gorkon is marked CC% on the source sheet. Use this as a crit-chance search target rather than a guaranteed best-in-slot claim."],
    source: "BlueMandalorian, STFC Community & Crew, Feb 4, 2026",
  },
  {
    id: "vger-hurak-ensign",
    group: "VGER Challenge",
    title: "Hurak - Ensign Suder / Annorax / Seska",
    encounter: "Hurak",
    schedule: "Monday and Friday",
    bridge: ["Ensign Suder", "Annorax", "Seska"],
    belowDeck: ["B'Elanna Torres", "Harry Kim", "Neelix", "PIC Hugh", "WoK Carol Marcus", "SNW Nurse Chapel", "Hugh", "Masriad Vael", "WoK Saavik", "Quasi", "WoK Joachim", "Zeph"],
    tech: ["Quantum Slipstream", "Chaos Deflector", "Agony Booth", "Godsend", "Cerritos Boost", "Excelsior Boost"],
    focus: ["Burning", "HHP/SHP Repair", "Apex Barrier"],
    avoid: ["Officers that trigger massive Apex Barrier on hostile"],
    notes: ["Experiment with below deck setup. Results vary by ship choice, tier, research, artifacts, tech, building bonuses, and active buffs."],
    source: "BlueMandalorian, updated Feb 5, 2026",
  },
  {
    id: "vger-gorn-ensign",
    group: "VGER Challenge",
    title: "Gorn - Ensign Suder / Annorax / Seska",
    encounter: "Gorn",
    schedule: "Tuesday and Thursday",
    bridge: ["Ensign Suder", "Annorax", "Seska"],
    swaps: ["Pike", "Kathryn Janeway", "Ent-E Picard"],
    belowDeck: ["WoK Joachim", "Harry Kim", "PIC Hugh", "B'Elanna Torres", "WoK Carol Marcus", "SNW Nurse Chapel", "Masriad Vael", "WoK Saavik", "Hugh", "Quasi", "Neelix", "Alok Sahar"],
    tech: ["Quantum Slipstream", "Chaos Deflector", "Agony Booth", "Godsend", "Cerritos Boost", "Excelsior Boost"],
    focus: ["Isolytic Damage", "Apex Barrier", "HHP/SHP Repair"],
    source: "BlueMandalorian, updated Feb 5, 2026",
  },
  {
    id: "vger-silent-trip",
    group: "VGER Challenge",
    title: "Silent - Trip / Annorax / Ensign Suder",
    encounter: "Silent",
    schedule: "Saturday",
    bridge: ["Trip Tucker", "Annorax", "Ensign Suder"],
    swaps: ["SNW M'Benga", "Kathryn Janeway", "Seska"],
    belowDeck: ["WoK Carol Marcus", "PIC Hugh", "WoK Joachim", "B'Elanna Torres", "SNW Nurse Chapel", "Harry Kim", "WoK McCoy", "Masriad Vael", "Hugh", "WoK Saavik", "Neelix", "Rachel Garrett"],
    tech: ["Quantum Slipstream", "Chaos Deflector", "Agony Booth", "Godsend", "Cerritos Boost", "Excelsior Boost"],
    focus: ["Apex Shred", "Critical Damage Reduction", "Critical Chance Reduction", "Apex Barrier", "HHP/SHP Repair"],
    source: "BlueMandalorian, updated Feb 5, 2026",
  },
  {
    id: "vger-orion-wip",
    group: "VGER Challenge",
    title: "Orion - fast kill / HHP survival",
    encounter: "Orion",
    schedule: "Wednesday and Sunday",
    bridge: ["S31 Georgiou", "Chang", "Ent-E Picard"],
    swaps: ["Ensign Suder", "Leslie", "Moreau", "Harcourt Fenton Mudd", "Pike"],
    belowDeck: ["PIC Hugh", "Neelix", "B'Elanna Torres", "SNW Nurse Chapel", "WoK Joachim", "WoK Carol Marcus", "Harry Kim", "WoK McCoy", "V'ger Ilia", "TMP Uhura", "WoK Saavik", "Quasi"],
    tech: ["Agony Booth", "Godsend", "Quantum Slipstream", "Excelsior Boost"],
    focus: ["Kill fast", "Survive massive HHP damage"],
    banned: ["Orion-only banned crew notes apply"],
    source: "BlueMandalorian, updated Feb 5, 2026",
  },
  {
    id: "vger-fighters",
    group: "VGER Challenge",
    title: "Excelsior vs. VGER Fighters",
    encounter: "Fighters",
    schedule: "Daily",
    bridge: ["Eurydice", "Pike", "Ensign Suder"],
    swaps: ["Seska", "Chang"],
    belowDeck: ["Harry Kim", "PIC Hugh", "B'Elanna Torres", "WoK Carol Marcus", "WoK Joachim", "Neelix"],
    tech: ["S31 Torpedo Pods", "Enaran Execution Post", "Excelsior Boost"],
    focus: ["HHP/SHP Repair", "Shot Delay"],
    source: "BlueMandalorian, updated Feb 5, 2026",
  },
  {
    id: "solomada-velox-69",
    group: "Borg Solomadas",
    title: "Velox/Borg Cube/Relativity vs. 69 Solomada",
    encounter: "Solomada 69",
    ship: "Velox",
    ships: ["Velox", "Borg Cube", "U.S.S. Relativity"],
    bridge: ["Miles O'Brien", "Benjamin Sisko", "Gwen DeMarco"],
    belowDeck: ["B'Elanna Torres", "Harry Kim", "Neelix", "Odo", "Ent-E Troi"],
    tech: ["Berserker Complex", "Chrono Deflector", "Quantum Slipstream", "Godsend"],
    boosts: ["Cerritos Support: Yes (3x)", "Defiant Reinforce: Yes for Cube/Velox", "Titan Max Fortify: Yes", "Armada Damage Exos: Yes"],
    focus: ["Stack Health", "Maverick Anti-Solomada Research"],
    source: "BlueMandalorian, Mar 16, 2026",
  },
  {
    id: "solomada-cube-69",
    group: "Borg Solomadas",
    title: "Borg Cube vs. 69 Solomada",
    encounter: "Solomada 69",
    ship: "Borg Cube",
    bridge: ["Seven of Nine", "Chakotay", "Kathryn Janeway"],
    belowDeck: ["WoK McCoy", "SNW Scotty", "WoK Joachim", "PIC Hugh"],
    tech: ["Quantum Slipstream", "Godsend"],
    boosts: ["Titan Max Fortify: Yes", "Armada Damage Exos: Yes"],
    focus: ["Stack Defense", "Maverick Anti-Solomada Research"],
    source: "BlueMandalorian, Mar 16, 2026",
  },
  {
    id: "solomada-vengeance-72",
    group: "Borg Solomadas",
    title: "Vengeance/Scimitar/Enterprise E vs. 72 Solomada",
    encounter: "Solomada 72",
    ship: "USS Vengeance",
    ships: ["USS Vengeance", "Scimitar", "USS Enterprise E"],
    bridge: ["Toli", "Dajash Tolra", "Five of Eleven"],
    belowDeck: ["B'Elanna Torres", "Harry Kim", "Neelix", "The Doctor", "PIC Hugh"],
    tech: ["Quantum Slipstream", "Chrono Deflector"],
    boosts: ["Cerritos Support: Yes (3x)", "Defiant Reinforce: Yes for Vengeance"],
    focus: ["Locked setup", "Maverick Anti-Solomada Research"],
    source: "BlueMandalorian guest edition, Mar 16, 2026",
  },
  {
    id: "borg-sphere-s31",
    group: "Conqueror Borg",
    title: "Borg Spheres - S31 / SNW M'Benga / Gorkon",
    encounter: "Conqueror Borg Sphere",
    bridge: ["S31 Georgiou", "SNW M'Benga", "Gorkon"],
    swaps: ["Chang"],
    belowDeck: ["WoK Carol Marcus", "WoK McCoy", "Harry Kim", "Neelix", "PIC Hugh", "B'Elanna Torres"],
    tech: ["Borg Operating Table", "Interplexing Beacon"],
    banned: ["Pike", "Kathryn Janeway", "Ent-E Picard"],
    notes: ["Post-Arkfall version. Use overall tech such as Chrono Deflector, Quantum Slipstream, Tolthian Mine, Temporal Conduit, Agony Booth, Godsend, Metreon Cascade, and Interphasic Mirror."],
    source: "BlueMandalorian, Apr 3, 2026",
  },
  {
    id: "borg-sphere-beverly",
    group: "Conqueror Borg",
    title: "Borg Spheres - Beverly / TNG Picard / Ent-E Data",
    encounter: "Conqueror Borg Sphere",
    bridge: ["Beverly Crusher", "TNG Picard", "Ent-E Data"],
    belowDeck: ["WoK Carol Marcus", "B'Elanna Torres", "PIC Hugh", "WoK McCoy", "Harry Kim", "Neelix"],
    tech: ["Borg Operating Table", "Interplexing Beacon"],
    banned: ["Pike", "Kathryn Janeway", "Ent-E Picard"],
    source: "BlueMandalorian, Apr 3, 2026",
  },
  {
    id: "drone-anti-interceptor",
    group: "Training Drones",
    title: "Academy Training Drones - Anti-Interceptor",
    encounter: "Anti-Interceptor",
    bridge: ["The Doctor", "Kathryn Janeway", "WoK McCoy"],
    belowDeck: ["WoK Carol Marcus", "PIC Hugh", "Harry Kim", "B'Elanna Torres", "Neelix"],
    tech: ["Quantum Slipstream", "Chrono Deflector"],
    focus: ["Health", "Defense", "Critical mitigation"],
    notes: ["Arcfall WIP. Tested crew feedback still expected."],
    source: "BlueMandalorian, Apr 29, 2026",
  },
  {
    id: "drone-anti-battleship",
    group: "Training Drones",
    title: "Academy Training Drones - Anti-Battleship",
    encounter: "Anti-Battleship",
    bridge: ["S31 Georgiou", "SNW Pike", "SNW T'Pring"],
    swaps: ["SNW Una", "Ent-E Data"],
    belowDeck: ["WoK Carol Marcus", "B'Elanna Torres", "PIC Hugh", "Quasi", "Harry Kim", "Neelix"],
    tech: ["Metreon Cascade", "Godsend"],
    focus: ["Increased Apex Barrier", "Massive critical damage mitigation"],
    source: "BlueMandalorian, Apr 29, 2026",
  },
  {
    id: "drone-anti-explorer",
    group: "Training Drones",
    title: "Academy Training Drones - Anti-Explorer",
    encounter: "Anti-Explorer",
    bridge: ["Ent-E Picard", "Ent-E Riker", "WoK Saavik"],
    swaps: ["Kathryn Janeway", "Ent-E Data", "Academy Doctor"],
    belowDeck: ["WoK Carol Marcus", "Tom Paris", "B'Elanna Torres", "Harry Kim", "Neelix", "Quasi"],
    tech: ["Agony Booth", "Temporal Conduit"],
    focus: ["Only hurt by Isolytic Damage", "Massive critical damage mitigation"],
    source: "BlueMandalorian, Apr 29, 2026",
  },
  {
    id: "drone-anti-wave",
    group: "Training Drones",
    title: "Duo Wave Defense - Anti-Wave",
    encounter: "Anti-Wave",
    bridge: ["WoK Saavik", "Annorax", "WoK McCoy"],
    belowDeck: ["WoK Carol Marcus", "B'Elanna Torres", "PIC Hugh", "Harry Kim", "Neelix", "Quasi"],
    tech: ["Quantum Slipstream", "Chrono Deflector"],
    notes: ["Hit a repair drone first thing in Wave 2. Killing a repair drone grants a 60 second protection, enough for a single wave of hostiles."],
    source: "BlueMandalorian, Apr 29, 2026",
  },
  {
    id: "drone-anti-drone",
    group: "Training Drones",
    title: "Duo Wave Defense - Anti-Drone",
    encounter: "Anti-Drone",
    bridge: ["Seska", "One of Eleven", "Ensign Suder"],
    swaps: ["Kathryn Janeway", "Chang"],
    belowDeck: ["WoK Carol Marcus", "B'Elanna Torres", "PIC Hugh", "Harry Kim", "Neelix", "Quasi"],
    tech: ["Enaran Execution Post", "Chrono Deflector"],
    focus: ["Increased Apex Shred", "Critical mitigation"],
    notes: ["Shield regen abilities like Seska OA and morale can help offset shield reduction against Venari Ral."],
    source: "BlueMandalorian, Apr 29, 2026",
  },
];

function pillList(
  values: string[] | undefined,
  color: "default" | "primary" | "secondary" | "warning" = "default",
  data?: GameData,
) {
  if (!values?.length) return <Typography variant="body2" color="text.secondary">None listed</Typography>;
  return (
    <Stack direction="row" spacing={0.75} useFlexGap flexWrap="wrap">
      {values.map((value) => (
        <GameAssetAvatar
          key={value}
          asset={resolveOfficerAsset(value, data)}
          label={value}
          variant="chip"
          color={color}
        />
      ))}
    </Stack>
  );
}

function getCaptain(setup: CrewSetup) {
  if (setup.captain !== undefined) return setup.captain;
  return setup.bridge.length === 3 ? setup.bridge[1] : null;
}

function getShipOptions(setup: CrewSetup) {
  return setup.ships?.length ? setup.ships : setup.ship ? [setup.ship] : [];
}

function getBridgeSeats(setup: CrewSetup) {
  const captain = getCaptain(setup);
  if (setup.bridge.length === 3) {
    return [
      { role: "Officer", officer: setup.bridge[0] },
      { role: "Captain", officer: captain ?? setup.bridge[1], captain: true },
      { role: "Officer", officer: setup.bridge[2] },
    ];
  }

  return setup.bridge.map((officer) => ({
    role: captain === officer ? "Captain" : "Officer",
    officer,
    captain: captain === officer,
  }));
}

function bridgeOfficerList(setup: CrewSetup, data?: GameData) {
  if (!setup.bridge?.length) return <Typography variant="body2" color="text.secondary">None listed</Typography>;
  const seats = getBridgeSeats(setup);

  return (
    <Box
      sx={{
        display: "grid",
        gridTemplateColumns: { xs: "1fr", sm: `repeat(${Math.min(seats.length, 3)}, minmax(0, 1fr))` },
        gap: 1,
      }}
    >
      {seats.map((seat, index) => (
        <Box
          key={`${seat.officer}-${index}`}
          sx={{
            border: "1px solid",
            borderColor: seat.captain ? "secondary.main" : "divider",
            bgcolor: seat.captain ? "secondary.main" : "background.default",
            color: seat.captain ? "secondary.contrastText" : "text.primary",
            borderRadius: 1,
            p: 1,
            minHeight: 76,
            display: "flex",
            flexDirection: "column",
            justifyContent: "center",
          }}
        >
          <Typography variant="caption" sx={{ opacity: 0.78 }}>{seat.role}</Typography>
          <GameAssetAvatar
            asset={resolveOfficerAsset(seat.officer, data)}
            label={seat.officer}
            variant="seat"
            captain={Boolean(seat.captain)}
            size={42}
          />
        </Box>
      ))}
    </Box>
  );
}

function shipContext(setup: CrewSetup, data?: GameData) {
  const ships = getShipOptions(setup);
  if (!ships.length) {
    return <Typography variant="body2" color="text.secondary">No fixed ship listed in the source sheet</Typography>;
  }

  return (
    <Stack direction="row" spacing={0.75} useFlexGap flexWrap="wrap">
      {ships.map((ship) => (
        <GameAssetAvatar
          key={ship}
          asset={resolveShipAsset(ship, data)}
          label={ship}
          variant="chip"
          color={ship === setup.ship ? "primary" : "default"}
        />
      ))}
    </Stack>
  );
}

function formatNumber(value: unknown, digits = 1) {
  const number = Number(value);
  if (!Number.isFinite(number)) return "n/a";
  const absolute = Math.abs(number);
  if (absolute >= 1_000_000_000_000) return `${(number / 1_000_000_000_000).toFixed(digits)}T`;
  if (absolute >= 1_000_000_000) return `${(number / 1_000_000_000).toFixed(digits)}B`;
  if (absolute >= 1_000_000) return `${(number / 1_000_000).toFixed(digits)}M`;
  if (absolute >= 1_000) return `${(number / 1_000).toFixed(digits)}K`;
  return number.toFixed(absolute < 10 ? digits : 0);
}

function formatPercent(value: unknown, digits = 1) {
  const number = Number(value);
  if (!Number.isFinite(number)) return "n/a";
  const percent = Math.abs(number) <= 1 ? number * 100 : number;
  return `${percent.toFixed(digits)}%`;
}

function evidenceSearchName(name: string | undefined) {
  return String(name ?? "")
    .replace(/[↿⇈⇊↑↓★☆]+/g, " ")
    .replace(/\([^)]*\)/g, " ")
    .replace(/[_-]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function normalizeSearchText(value: unknown) {
  return evidenceSearchName(String(value ?? ""))
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function splitNames(value: string | null | undefined) {
  return String(value ?? "")
    .split(/\s*[|,/]\s*/)
    .map((name) => name.trim())
    .filter(Boolean);
}

function bridgeForSeatDisplay(bridge: string | null | undefined, captain: string | null | undefined) {
  const names = splitNames(bridge).slice(0, 3);
  if (!names.length) return [];
  const captainName = String(captain ?? "").trim();
  if (!captainName || names.length !== 3) return names;
  const captainIndex = names.findIndex((name) => name.toLowerCase() === captainName.toLowerCase());
  if (captainIndex < 0 || captainIndex === 1) return names;
  const officers = names.filter((_name, index) => index !== captainIndex);
  return [officers[0], names[captainIndex], officers[1]].filter(Boolean);
}

function observedShipLabel(row: ObservedCrewResult) {
  return `${row.ship_name ?? "Unknown ship"}${row.ship_level ? ` L${row.ship_level}` : ""}`;
}

function observedTargetLabel(row: ObservedCrewResult) {
  const target = row.target_family || row.opponent_ship_name || row.opponent_name || "target";
  return `${target}${row.target_level ? ` L${row.target_level}` : ""}`;
}

function observedGrindingScore(row: ObservedCrewResult) {
  const battles = Number(row.battles ?? 0);
  const trade = Number(row.avg_damage_exchange_ratio ?? 0);
  const mitigation = Number(row.avg_overall_mitigation_pct ?? 0);
  const netHull = Number(row.avg_net_hull_damage_after_repairs ?? 0);
  const rounds = Number(row.avg_rounds ?? 0);
  const combat = Number(row.avg_encounter_score ?? 0);

  return (
    Math.min(Math.max(battles, 0), 20) * 10 +
    Math.min(Math.max(trade, 0), 1000) * 0.18 +
    Math.min(Math.max(Math.abs(mitigation) <= 1 ? mitigation * 100 : mitigation, 0), 100) * 1.5 +
    (Number.isFinite(combat) ? Math.log10(Math.max(1, Math.abs(combat))) * 8 : 0) -
    (Number.isFinite(netHull) && netHull > 0 ? Math.log10(Math.max(1, netHull)) * 7 : 0) -
    (Number.isFinite(rounds) ? Math.min(Math.max(rounds, 0), 50) * 2 : 0)
  );
}

function buildHostileOptions(data: GameData): HostileOption[] {
  const deduped = new Map<string, HostileOption>();

  for (const hostile of Object.values(data.hostile)) {
    const name =
      lookupTranslation(data.translations.ships, hostile.loca_id, "ship_name") ||
      lookupTranslation(data.translations.officer_names, hostile.loca_id, "officer_name") ||
      `Hostile ${hostile.id}`;

    const option = {
      id: hostile.id,
      name,
      level: hostile.level,
      strength: hostile.strength,
      shipType: Number(hostile.ship_type),
      label: `L${hostile.level} ${name} (${formatNumber(hostile.strength, 1)})`,
      searchText: normalizeSearchText(`${name} ${hostile.level} L${hostile.level} ${hostile.id}`),
    };

    const key = `${normalizeSearchText(name)}|${hostile.level}|${Number(hostile.ship_type)}|${Math.round(Number(hostile.strength) || 0)}`;
    const existing = deduped.get(key);
    if (!existing || option.id < existing.id) deduped.set(key, option);
  }

  return [...deduped.values()]
    .map((hostile) => {
      return {
        ...hostile,
        label:
          `${hostile.level ? `L${hostile.level} ` : ""}${hostile.name} ` +
          `(${formatNumber(hostile.strength, 1)})`,
      };
    })
    .sort((left, right) => left.name.localeCompare(right.name) || left.level - right.level);
}

function targetLooksLikeSoloArmada(option: HostileOption) {
  const text = option.searchText;
  return /\bsolo\b/.test(text) || /\bsolomada\b/.test(text) || /\bfcm solo armada\b/.test(text);
}

function targetLooksLikeOutpost(option: HostileOption) {
  const text = option.searchText;
  return /\boutpost\b|\bstation\b|\bstarbase\b|\bbase\b/.test(text);
}

function targetMatchesMode(option: HostileOption, mode: EncounterMode) {
  const isArmadaTarget = option.shipType === 1;
  const isSoloArmada = targetLooksLikeSoloArmada(option);
  const isOutpost = targetLooksLikeOutpost(option);

  if (mode === "solo-armada") return isArmadaTarget && isSoloArmada;
  if (mode === "armada") return isArmadaTarget && !isSoloArmada;
  if (mode === "outpost") return isOutpost;
  return !isArmadaTarget && !isOutpost;
}

function filterHostileOptions(options: HostileOption[], inputValue: string) {
  const terms = normalizeSearchText(inputValue).split(" ").filter(Boolean);
  if (!terms.length) return options.slice(0, 150);

  return options
    .map((option) => {
      const haystack = option.searchText;
      const score = terms.reduce((sum, term) => {
        if (haystack === term) return sum + 100;
        if (haystack.startsWith(term)) return sum + 40;
        if (haystack.includes(` ${term}`)) return sum + 25;
        if (haystack.includes(term)) return sum + 10;
        return sum - 1000;
      }, 0);
      return { option, score };
    })
    .filter((entry) => entry.score > -500)
    .sort((left, right) => right.score - left.score || left.option.level - right.option.level)
    .slice(0, 150)
    .map((entry) => entry.option);
}

function setupMatchesFinder(setup: CrewSetup, mode: EncounterMode, target?: HostileOption | null) {
  const targetNeedle = evidenceSearchName(target?.name).toLowerCase();
  const groupMatch =
    mode === "outpost"
      ? setup.group === "Outposts"
      : mode === "solo-armada"
        ? /solo|solomada/i.test(`${setup.group} ${setup.encounter} ${setup.title}`)
        : mode === "armada"
          ? /armada/i.test(`${setup.group} ${setup.encounter} ${setup.title}`)
          : !/outpost/i.test(setup.group) && !/solomada/i.test(`${setup.group} ${setup.encounter}`);

  if (!groupMatch) return false;
  if (!targetNeedle) return true;

  const haystack = [
    setup.title,
    setup.encounter,
    setup.ship,
    ...(setup.ships ?? []),
    ...(setup.focus ?? []),
    ...(setup.notes ?? []),
  ].filter(Boolean).join(" ").toLowerCase();

  return haystack.includes(targetNeedle) || targetNeedle.includes(setup.encounter.toLowerCase());
}

function staticTechMatchesForRow(row: ObservedCrewResult, mode: EncounterMode) {
  const targetText = observedTargetLabel(row).toLowerCase();
  const matches = crewSetups.filter((setup) => {
    if (!setupMatchesFinder(setup, mode, null)) return false;
    const haystack = [
      setup.title,
      setup.encounter,
      setup.ship,
      ...(setup.ships ?? []),
      ...(setup.focus ?? []),
      ...(setup.notes ?? []),
    ].filter(Boolean).join(" ").toLowerCase();
    return targetText.includes(setup.encounter.toLowerCase()) || haystack.split(/\s+/).some((word) => word.length > 4 && targetText.includes(word));
  });
  const values = matches.flatMap((setup) => [...(setup.tech ?? []), ...(setup.boosts ?? [])]);
  return Array.from(new Set(values)).slice(0, 10);
}

function copyObservedText(row: ObservedCrewResult) {
  return [
    `Observed setup: ${observedShipLabel(row)} vs ${observedTargetLabel(row)}`,
    row.captain ? `Captain: ${row.captain}` : undefined,
    row.bridge_officers ? `Bridge: ${row.bridge_officers}` : undefined,
    row.below_deck_officers ? `Below deck: ${row.below_deck_officers}` : undefined,
    `Evidence: ${row.battles} battles`,
    `Net hull: ${formatNumber(row.avg_net_hull_damage_after_repairs)}`,
    `Trade: ${formatNumber(row.avg_damage_exchange_ratio)}`,
    `Mitigation: ${formatPercent(row.avg_overall_mitigation_pct)}`,
    `Rounds: ${formatNumber(row.avg_rounds, 2)}`,
  ].filter(Boolean).join("\n");
}

function copyText(setup: CrewSetup) {
  const captain = getCaptain(setup);
  return [
    setup.title,
    `Encounter: ${setup.encounter}`,
    setup.ship ? `Ship: ${setup.ship}` : undefined,
    setup.ships?.length ? `Ship options: ${setup.ships.join(", ")}` : undefined,
    setup.schedule ? `Schedule: ${setup.schedule}` : undefined,
    captain ? `Captain: ${captain}` : undefined,
    `Bridge: ${setup.bridge.join(" / ")}`,
    setup.swaps?.length ? `Swaps: ${setup.swaps.join(", ")}` : undefined,
    setup.belowDeck?.length ? `Below deck: ${setup.belowDeck.join(", ")}` : undefined,
    setup.tech?.length ? `Tech: ${setup.tech.join(", ")}` : undefined,
    setup.boosts?.length ? `Boosts: ${setup.boosts.join(", ")}` : undefined,
    setup.focus?.length ? `Focus: ${setup.focus.join(", ")}` : undefined,
    setup.avoid?.length ? `Avoid: ${setup.avoid.join(", ")}` : undefined,
    setup.banned?.length ? `Banned: ${setup.banned.join(", ")}` : undefined,
    setup.notes?.length ? `Notes: ${setup.notes.join(" ")}` : undefined,
    setup.source ? `Source: ${setup.source}` : undefined,
  ].filter(Boolean).join("\n");
}

export function OfficerSetups() {
  const [group, setGroup] = useState(setupGroups[0]);
  const [query, setQuery] = useState("");
  const [shipFilter, setShipFilter] = useState("all");
  const [copied, setCopied] = useState<string | undefined>();
  const [finderMode, setFinderMode] = useState<EncounterMode>("hostile");
  const [selectedTarget, setSelectedTarget] = useState<HostileOption | null>(null);
  const gameData = useQuery({
    queryKey: ["game-data"],
    queryFn: async () => {
      const response = await fetch("/data/game-data/all.json");
      if (!response.ok) throw new Error("Could not load game data");
      return (await response.json()) as GameData;
    },
  });

  const hostileOptions = useMemo(
    () => gameData.data ? buildHostileOptions(gameData.data) : [],
    [gameData.data],
  );

  const filteredHostileOptions = useMemo(
    () => hostileOptions.filter((option) => targetMatchesMode(option, finderMode)),
    [finderMode, hostileOptions],
  );

  React.useEffect(() => {
    if (selectedTarget && !targetMatchesMode(selectedTarget, finderMode)) {
      setSelectedTarget(null);
    }
  }, [finderMode, selectedTarget]);

  const observedRecommendations = useQuery({
    queryKey: ["officer-setup-finder", finderMode, selectedTarget?.name, selectedTarget?.level],
    queryFn: async () => {
      const params = new URLSearchParams();
      params.set("limit", "12");
      params.set("days", "120");
      params.set("encounter", finderMode);

      const targetSearch = evidenceSearchName(selectedTarget?.name);
      if (targetSearch) params.set("target", targetSearch);

      const response = await fetch(`${LOCAL_SYNC_BASE_URL}/public/ai-assist/observed?${params.toString()}`);
      if (!response.ok) throw new Error("Could not load observed crew evidence");
      return (await response.json()) as ObservedResponse;
    },
    enabled: group === "Build Finder" && Boolean(selectedTarget?.name),
    staleTime: 60 * 1000,
  });

  const sortedObservedRows = useMemo(
    () =>
      [...(observedRecommendations.data?.results ?? [])]
        .sort((left, right) => observedGrindingScore(right) - observedGrindingScore(left))
        .slice(0, 6),
    [observedRecommendations.data?.results],
  );

  const fallbackSetups = useMemo(
    () => crewSetups.filter((setup) => setupMatchesFinder(setup, finderMode, selectedTarget)).slice(0, 4),
    [finderMode, selectedTarget],
  );

  const visibleSetups = useMemo(() => {
    const needle = query.trim().toLowerCase();
    return crewSetups.filter((setup) => {
      const matchesGroup = setup.group === group;
      const haystack = [
        setup.title,
        setup.encounter,
        setup.ship,
        ...(setup.ships ?? []),
        setup.schedule,
        ...(setup.bridge ?? []),
        ...(setup.swaps ?? []),
        ...(setup.belowDeck ?? []),
        ...(setup.tech ?? []),
        ...(setup.boosts ?? []),
        ...(setup.focus ?? []),
        ...(setup.notes ?? []),
      ].filter(Boolean).join(" ").toLowerCase();
      const matchesQuery = !needle || haystack.includes(needle);
      const matchesShip = shipFilter === "all" || setup.ship === shipFilter || setup.ships?.includes(shipFilter) || setup.encounter === shipFilter;
      return matchesGroup && matchesQuery && matchesShip;
    });
  }, [group, query, shipFilter]);

  const filterOptions = useMemo(() => {
    const values = crewSetups
      .filter((setup) => setup.group === group)
      .flatMap((setup) => [...getShipOptions(setup), setup.encounter])
      .filter(Boolean) as string[];
    return Array.from(new Set(values)).sort();
  }, [group]);

  const handleCopy = async (setup: CrewSetup) => {
    await navigator.clipboard.writeText(copyText(setup));
    setCopied(setup.title);
    window.setTimeout(() => setCopied(undefined), 2500);
  };

  const handleCopyObserved = async (row: ObservedCrewResult) => {
    await navigator.clipboard.writeText(copyObservedText(row));
    setCopied(`${row.captain ?? "observed setup"} for ${observedTargetLabel(row)}`);
    window.setTimeout(() => setCopied(undefined), 2500);
  };

  return (
    <Frame title="Officer Setup Helper">
      <Box sx={{ py: 3 }}>
        <Stack spacing={3}>
          <Paper variant="outlined" sx={{ p: 2 }}>
            <Stack spacing={2}>
              <Typography variant="h4">Officer Setup Helper</Typography>
              <Typography color="text.secondary">
                Searchable crew sheets for outposts, challenge hostiles, Borg Solomadas, Conqueror Borg, and Academy drone waves.
              </Typography>
              <Tabs
                value={group}
                onChange={(_event, value) => {
                  setGroup(value);
                  setShipFilter("all");
                }}
                variant="scrollable"
                scrollButtons="auto"
              >
                {setupGroups.map((name) => <Tab key={name} value={name} label={name} />)}
              </Tabs>
              {group === "Build Finder" ? (
                <Stack direction={{ xs: "column", lg: "row" }} spacing={2}>
                  <FormControl sx={{ minWidth: { xs: "100%", lg: 220 } }}>
                    <InputLabel id="finder-mode-label">Fight type</InputLabel>
                    <Select
                      labelId="finder-mode-label"
                      label="Fight type"
                      value={finderMode}
                      onChange={(event) => setFinderMode(event.target.value as EncounterMode)}
                    >
                      <MenuItem value="hostile">Hostile</MenuItem>
                      <MenuItem value="solo-armada">Solo armada</MenuItem>
                      <MenuItem value="armada">Group armada</MenuItem>
                      <MenuItem value="outpost">Outpost</MenuItem>
                    </Select>
                  </FormControl>
                  <Autocomplete
                    fullWidth
                    options={filteredHostileOptions}
                    value={selectedTarget}
                    onChange={(_event, value) => setSelectedTarget(value)}
                    getOptionLabel={(option) => option.label}
                    isOptionEqualToValue={(option, value) => option.id === value.id}
                    filterOptions={(options, state) => filterHostileOptions(options, state.inputValue)}
                    loading={gameData.isLoading}
                    noOptionsText={`No ${finderMode.replace("-", " ")} targets found`}
                    renderInput={(params) => (
                      <TextField
                        {...params}
                        label="Search or select hostile / target"
                        placeholder={`Showing ${finderMode.replace("-", " ")} targets only`}
                        InputProps={{
                          ...params.InputProps,
                          endAdornment: (
                            <>
                              {gameData.isLoading ? <CircularProgress color="inherit" size={18} /> : null}
                              {params.InputProps.endAdornment}
                            </>
                          ),
                        }}
                      />
                    )}
                  />
                </Stack>
              ) : (
                <Stack direction={{ xs: "column", md: "row" }} spacing={2}>
                  <TextField
                    fullWidth
                    label="Search officer, tech, encounter, note"
                    value={query}
                    onChange={(event) => setQuery(event.target.value)}
                  />
                  <FormControl sx={{ minWidth: 220 }}>
                    <InputLabel id="crew-filter-label">Filter</InputLabel>
                    <Select
                      labelId="crew-filter-label"
                      label="Filter"
                      value={shipFilter}
                      onChange={(event) => setShipFilter(event.target.value)}
                      startAdornment={<FilterAltIcon fontSize="small" />}
                    >
                      <MenuItem value="all">All setups</MenuItem>
                      {filterOptions.map((option) => <MenuItem key={option} value={option}>{option}</MenuItem>)}
                    </Select>
                  </FormControl>
                </Stack>
              )}
              {copied && <Alert severity="success">Copied {copied}</Alert>}
            </Stack>
          </Paper>

          {group === "Build Finder" ? (
            <Stack spacing={2}>
              <Paper variant="outlined" sx={{ p: 2 }}>
                <Stack spacing={1.5}>
                  <Stack direction="row" alignItems="center" spacing={1}>
                    <Typography variant="h6">Observed Recommendations</Typography>
                    {observedRecommendations.isFetching ? <CircularProgress size={18} /> : null}
                  </Stack>
                  <Typography variant="body2" color="text.secondary">
                    Select a target to pull parsed battle-log evidence. The page ranks for grinding by repeat samples, low hull cost, trade ratio, mitigation, then combat score.
                  </Typography>
                  {!selectedTarget ? (
                    <Alert severity="info">
                      Pick a hostile or target above to load observed recommendations. Static setup matches below can still help with planning.
                    </Alert>
                  ) : null}
                  {observedRecommendations.isError ? (
                    <Alert severity="warning">Could not load observed battle evidence. Static setup suggestions are still shown below.</Alert>
                  ) : null}
                  {selectedTarget && !observedRecommendations.isFetching && !sortedObservedRows.length ? (
                    <Alert severity="info">
                      No observed rows matched this selection yet. Pick a broader fight type, clear the target, or use the static setup suggestions below as a starting plan.
                    </Alert>
                  ) : null}
                </Stack>
              </Paper>

              {sortedObservedRows.length ? (
                <Box sx={{ display: "grid", gridTemplateColumns: { xs: "1fr", xl: "1fr 1fr" }, gap: 2 }}>
                  {sortedObservedRows.map((row, index) => (
                    <Paper key={`${row.ship_name}-${row.target_family}-${row.captain}-${index}`} variant="outlined" sx={{ p: 2 }}>
                      <Stack spacing={2}>
                        <Stack direction="row" alignItems="flex-start" justifyContent="space-between" spacing={2}>
                          <Box>
                            <Typography variant="h6">
                              #{index + 1} {row.captain ?? "Observed crew"} on {observedShipLabel(row)}
                            </Typography>
                            <Typography variant="body2" color="text.secondary">
                              {observedTargetLabel(row)} · {row.battles} battle{row.battles === 1 ? "" : "s"} · {row.player_count ?? "n/a"} player{row.player_count === 1 ? "" : "s"}
                            </Typography>
                          </Box>
                          <Button size="small" startIcon={<ContentCopyIcon />} onClick={() => handleCopyObserved(row)}>
                            Copy
                          </Button>
                        </Stack>
                        <Divider />
                        <Box>
                          <Typography variant="subtitle2" gutterBottom>Recommended Ship</Typography>
                          <GameAssetAvatar
                            asset={resolveShipAsset(row.ship_name ?? "", gameData.data)}
                            label={observedShipLabel(row)}
                            variant="chip"
                            color="primary"
                          />
                        </Box>
                        <Box>
                          <Typography variant="subtitle2" gutterBottom>Bridge Seats</Typography>
                          {bridgeOfficerList({
                            id: `observed-${index}`,
                            group: "Observed",
                            title: row.captain ?? "Observed crew",
                            encounter: observedTargetLabel(row),
                            bridge: bridgeForSeatDisplay(row.bridge_officers, row.captain),
                            captain: row.captain ?? splitNames(row.bridge_officers)[0] ?? null,
                          }, gameData.data)}
                        </Box>
                        <Box>
                          <Typography variant="subtitle2" gutterBottom>Below Deck</Typography>
                          {pillList(splitNames(row.below_deck_officers), "default", gameData.data)}
                        </Box>
                        <Box>
                          <Typography variant="subtitle2" gutterBottom>FT / CT / Boosts</Typography>
                          {staticTechMatchesForRow(row, finderMode).length ? (
                            <Stack spacing={0.75}>
                              {pillList(staticTechMatchesForRow(row, finderMode), "secondary")}
                              <Typography variant="caption" color="text.secondary">
                                Static sheet suggestion. Keep exact FT, CT, projectile, and exos fixed when testing because the observed summary does not fully expose them yet.
                              </Typography>
                            </Stack>
                          ) : (
                            <Typography variant="body2" color="text.secondary">
                              Not fully captured in this observed summary yet. Keep FT, CT, projectile, and exos fixed when testing this setup.
                            </Typography>
                          )}
                        </Box>
                        <Stack direction="row" spacing={1} useFlexGap flexWrap="wrap">
                          <Chip label={`Net hull ${formatNumber(row.avg_net_hull_damage_after_repairs)}`} color="primary" variant="outlined" />
                          <Chip label={`Trade ${formatNumber(row.avg_damage_exchange_ratio)}`} variant="outlined" />
                          <Chip label={`Mit ${formatPercent(row.avg_overall_mitigation_pct)}`} variant="outlined" />
                          <Chip label={`Rounds ${formatNumber(row.avg_rounds, 2)}`} variant="outlined" />
                          <Chip label={`Score ${formatNumber(row.avg_encounter_score)}`} variant="outlined" />
                        </Stack>
                      </Stack>
                    </Paper>
                  ))}
                </Box>
              ) : null}

              <Paper variant="outlined" sx={{ p: 2 }}>
                <Stack spacing={1}>
                  <Typography variant="h6">Static Setup Sheet Matches</Typography>
                  <Typography variant="body2" color="text.secondary">
                    Use these when observed evidence is missing or too thin. They are planning suggestions, not proof from your logs.
                  </Typography>
                </Stack>
              </Paper>
              <Box sx={{ display: "grid", gridTemplateColumns: { xs: "1fr", xl: "1fr 1fr" }, gap: 2 }}>
                {fallbackSetups.map((setup) => (
                  <Paper key={setup.id} variant="outlined" sx={{ p: 2 }}>
                    <Stack spacing={2}>
                      <Stack direction="row" alignItems="flex-start" justifyContent="space-between" spacing={2}>
                        <Box>
                          <Typography variant="h6">{setup.title}</Typography>
                          <Typography variant="body2" color="text.secondary">
                            {setup.encounter}{getShipOptions(setup).length ? ` - ${getShipOptions(setup).join(" / ")}` : ""}
                          </Typography>
                        </Box>
                        <Button size="small" startIcon={<ContentCopyIcon />} onClick={() => handleCopy(setup)}>
                          Copy
                        </Button>
                      </Stack>
                      <Divider />
                      {bridgeOfficerList(setup, gameData.data)}
                      <Box>
                        <Typography variant="subtitle2" gutterBottom>Below Deck</Typography>
                        {pillList(setup.belowDeck, "default", gameData.data)}
                      </Box>
                      <Box>
                        <Typography variant="subtitle2" gutterBottom>FT / CT / Boosts</Typography>
                        {pillList([...(setup.tech ?? []), ...(setup.boosts ?? [])], "secondary")}
                      </Box>
                      {setup.notes?.length ? <Alert severity="info">{setup.notes.join(" ")}</Alert> : null}
                    </Stack>
                  </Paper>
                ))}
              </Box>
            </Stack>
          ) : (
          <Box sx={{ display: "grid", gridTemplateColumns: { xs: "1fr", xl: "1fr 1fr" }, gap: 2 }}>
            {visibleSetups.map((setup) => (
              <Paper key={setup.id} variant="outlined" sx={{ p: 2 }}>
                <Stack spacing={2}>
                  <Stack direction="row" alignItems="flex-start" justifyContent="space-between" spacing={2}>
                    <Box>
                      <Typography variant="h6">{setup.title}</Typography>
                    <Typography variant="body2" color="text.secondary">
                      {setup.encounter}{getShipOptions(setup).length ? ` - ${getShipOptions(setup).join(" / ")}` : ""}{setup.schedule ? ` - ${setup.schedule}` : ""}
                    </Typography>
                    </Box>
                    <Button size="small" startIcon={<ContentCopyIcon />} onClick={() => handleCopy(setup)}>
                      Copy
                    </Button>
                  </Stack>
                  <Divider />
                  <Box>
                    <Typography variant="subtitle2" gutterBottom>Ship Context</Typography>
                    {shipContext(setup, gameData.data)}
                  </Box>
                  <Box>
                    <Typography variant="subtitle2" gutterBottom>Bridge Seats</Typography>
                    {getCaptain(setup) ? (
                      <Typography variant="body2" color="text.secondary" sx={{ mb: 1 }}>
                        Source layout: Officer / Captain / Officer
                      </Typography>
                    ) : null}
                    {bridgeOfficerList(setup, gameData.data)}
                  </Box>
                  {setup.swaps?.length ? (
                    <Box>
                      <Typography variant="subtitle2" gutterBottom>Swaps</Typography>
                      {pillList(setup.swaps, "warning", gameData.data)}
                    </Box>
                  ) : null}
                  <Box>
                    <Typography variant="subtitle2" gutterBottom>Below Deck</Typography>
                    {pillList(setup.belowDeck, "default", gameData.data)}
                  </Box>
                  <Box>
                    <Typography variant="subtitle2" gutterBottom>Tech</Typography>
                    {pillList(setup.tech, "secondary")}
                  </Box>
                  {setup.boosts?.length ? (
                    <Box>
                      <Typography variant="subtitle2" gutterBottom>Boosts</Typography>
                      {pillList(setup.boosts)}
                    </Box>
                  ) : null}
                  {setup.focus?.length ? (
                    <Box>
                      <Typography variant="subtitle2" gutterBottom>Emphasis</Typography>
                      {pillList(setup.focus)}
                    </Box>
                  ) : null}
                  {(setup.avoid?.length || setup.banned?.length) ? (
                    <Alert severity="warning">
                      {[...(setup.avoid ?? []), ...(setup.banned ?? [])].join("; ")}
                    </Alert>
                  ) : null}
                  {setup.notes?.length ? (
                    <Alert severity="info">
                      {setup.notes.join(" ")}
                    </Alert>
                  ) : null}
                  {setup.source ? (
                    <Typography variant="caption" color="text.secondary">{setup.source}</Typography>
                  ) : null}
                </Stack>
              </Paper>
            ))}
          </Box>
          )}
        </Stack>
      </Box>
    </Frame>
  );
}
