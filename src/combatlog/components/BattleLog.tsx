import * as React from "react";
import { Box, Button, Chip, Collapse, MenuItem, Paper, Stack, TextField, Typography } from "@mui/material";
import ExpandLessIcon from "@mui/icons-material/ExpandLess";
import ExpandMoreIcon from "@mui/icons-material/ExpandMore";
import VerticalAlignBottomIcon from "@mui/icons-material/VerticalAlignBottom";
import VerticalAlignTopIcon from "@mui/icons-material/VerticalAlignTop";
import { CombatAssetLabel } from "./CombatAssetLabel";
import { attackDamage } from "../util/attackDamage";
import { ColumnDefinition, CombatLogCell, CombatLogTable } from "./CombatLogTable";
import { ShipComponentWeapon } from "../../util/gameData";
import {
  CombatLogParsedData,
  GameData,
  getWeaponDamageType,
  lookupBattleLogAbility,
  lookupComponent,
  RawCombatLog,
} from "../util/combatLog";

export interface BattleLogProps {
  parsedData: CombatLogParsedData;
  input: RawCombatLog;
  data: GameData;
  raw_json: boolean;
  viewer?: {
    player_id?: string | number | null;
    display_name?: string | null;
  };
}
const roundTo2Digits = (x: number) => Math.round((x + Number.EPSILON) * 100.0) / 100.0;

const compactNumber = (value: unknown) => {
  const number = typeof value === "number" ? value : Number(value);
  if (!Number.isFinite(number)) return value === undefined || value === null ? "???" : `${value}`;
  if (Math.abs(number) < 1000) {
    return number.toLocaleString(undefined, { maximumFractionDigits: 2 });
  }
  return new Intl.NumberFormat(undefined, {
    notation: "compact",
    maximumFractionDigits: 2,
  }).format(number);
};

type RoundStats = {
  attacks: number;
  charges: number;
  abilities: number;
  triggers: number;
  crits: number;
  shieldDamage: number;
  hullDamage: number;
  polaronDamage: number;
  polaronMitigated: number;
  infusionDamage: number;
  infusionMitigated: number;
  hullMelt: number;
  repairs: number;
  repairAmount: number;
};

type SubRoundRows = {
  subRound: number;
  rows: CombatLogCell[][];
  timelineRows: TimelineRow[];
  stats: RoundStats;
};

type RoundRows = {
  round: number;
  repairRows: CombatLogCell[][];
  repairTimelineRows: TimelineRow[];
  meltTimelineRows: TimelineRow[];
  subRounds: SubRoundRows[];
  stats: RoundStats;
};

type TimelineTone = "outgoing" | "incoming" | "ability" | "repair" | "charge" | "neutral";

type TimelineRow = {
  id: string;
  tone: TimelineTone;
  label: string;
  subject: React.ReactNode;
  object?: React.ReactNode;
  detail: React.ReactNode;
  chips?: React.ReactNode[];
};

const emptyStats = (): RoundStats => ({
  attacks: 0,
  charges: 0,
  abilities: 0,
  triggers: 0,
  crits: 0,
  shieldDamage: 0,
  hullDamage: 0,
  polaronDamage: 0,
  polaronMitigated: 0,
  infusionDamage: 0,
  infusionMitigated: 0,
  hullMelt: 0,
  repairs: 0,
  repairAmount: 0,
});

const addStats = (target: RoundStats, source: Partial<RoundStats>) => {
  target.attacks += source.attacks ?? 0;
  target.charges += source.charges ?? 0;
  target.abilities += source.abilities ?? 0;
  target.triggers += source.triggers ?? 0;
  target.crits += source.crits ?? 0;
  target.shieldDamage += source.shieldDamage ?? 0;
  target.hullDamage += source.hullDamage ?? 0;
  target.polaronDamage += source.polaronDamage ?? 0;
  target.polaronMitigated += source.polaronMitigated ?? 0;
  target.infusionDamage += source.infusionDamage ?? 0;
  target.infusionMitigated += source.infusionMitigated ?? 0;
  target.hullMelt += source.hullMelt ?? 0;
  target.repairs += source.repairs ?? 0;
  target.repairAmount += source.repairAmount ?? 0;
};

function shipCell(shipId: number | string, parsedData: CombatLogParsedData, input: RawCombatLog, data: GameData) {
  const ship = parsedData.shipById[shipId];
  if (!ship) return "???";
  const hullId = ship.fleetInfo.hull_ids?.[0] ?? ship.fleetData.hull_ids?.[ship.infoIndex];
  return (
    <CombatAssetLabel
      key={`${ship.shipId}:${hullId}:battle`}
      data={data}
      kind="ship"
      id={hullId}
      label={ship.displayName}
      secondary={ship.details ? undefined : ""}
    />
  );
}

const normalizeViewerText = (value: unknown) =>
  String(value ?? "")
    .replace(/\[[^\]]+\]/g, " ")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .trim();

const chooseViewerShipIds = (
  parsedData: CombatLogParsedData,
  viewer?: BattleLogProps["viewer"],
) => {
  const viewerPlayerId = String(viewer?.player_id ?? "").trim();
  const viewerName = normalizeViewerText(viewer?.display_name);
  const matched = parsedData.allShips.find((ship) => {
    if (viewerPlayerId && String(ship.playerId ?? "").trim() === viewerPlayerId) return true;
    const shipName = normalizeViewerText(ship.displayName);
    return Boolean(viewerName && shipName && (shipName === viewerName || shipName.includes(viewerName) || viewerName.includes(shipName)));
  });
  const side = matched?.side ?? "initiator";
  return new Set(parsedData.allShips.filter((ship) => ship.side === side).map((ship) => String(ship.shipId)));
};

const toneStyle: Record<TimelineTone, { bg: string; border: string; accent: string }> = {
  outgoing: { bg: "rgba(14, 165, 233, 0.14)", border: "rgba(56, 189, 248, 0.38)", accent: "#38bdf8" },
  incoming: { bg: "rgba(239, 68, 68, 0.18)", border: "rgba(248, 113, 113, 0.45)", accent: "#f87171" },
  ability: { bg: "rgba(245, 158, 11, 0.13)", border: "rgba(251, 191, 36, 0.42)", accent: "#fbbf24" },
  repair: { bg: "rgba(20, 184, 166, 0.14)", border: "rgba(45, 212, 191, 0.42)", accent: "#2dd4bf" },
  charge: { bg: "rgba(168, 85, 247, 0.13)", border: "rgba(192, 132, 252, 0.38)", accent: "#c084fc" },
  neutral: { bg: "rgba(148, 163, 184, 0.11)", border: "rgba(148, 163, 184, 0.28)", accent: "#94a3b8" },
};

const TimelineItem = ({ row }: { row: TimelineRow }) => {
  const style = toneStyle[row.tone];
  return (
    <Box
      sx={{
        border: "1px solid",
        borderColor: style.border,
        bgcolor: style.bg,
        borderRadius: 1,
        overflow: "hidden",
        position: "relative",
      }}
    >
      <Box sx={{ position: "absolute", inset: "0 auto 0 0", width: 4, bgcolor: style.accent }} />
      <Stack
        direction={{ xs: "column", md: "row" }}
        spacing={1}
        justifyContent="space-between"
        sx={{ pl: 1.5, pr: 1.25, py: 1 }}
      >
        <Stack spacing={0.6} sx={{ minWidth: 0 }}>
          <Stack direction="row" spacing={0.75} alignItems="center" useFlexGap flexWrap="wrap">
            <Chip size="small" label={row.label} sx={{ height: 22, fontWeight: 800 }} />
            <Box sx={{ minWidth: 0 }}>{row.subject}</Box>
            {row.object && (
              <Typography variant="body2" color="text.secondary" sx={{ minWidth: 0 }}>
                {"->"} {row.object}
              </Typography>
            )}
          </Stack>
          <Box sx={{ color: "text.primary", fontSize: "0.875rem" }}>
            {row.detail}
          </Box>
        </Stack>
        {row.chips?.length ? (
          <Stack direction="row" spacing={0.6} useFlexGap flexWrap="wrap" justifyContent={{ xs: "flex-start", md: "flex-end" }}>
            {row.chips}
          </Stack>
        ) : null}
      </Stack>
    </Box>
  );
};

export const BattleLog = ({ parsedData, input, data, viewer }: BattleLogProps) => {
  const [openParserRows, setOpenParserRows] = React.useState<Record<string, boolean>>({});
  const [openRounds, setOpenRounds] = React.useState<Record<number, boolean>>(() => ({}));
  const [focusedRound, setFocusedRound] = React.useState<number | "">("");
  const viewerShipIds = React.useMemo(() => chooseViewerShipIds(parsedData, viewer), [parsedData, viewer]);
  const columns: ColumnDefinition[] = [
    { label: "Rnd", align: "center", width: 44 },
    { label: "Sub", align: "center", width: 44 },
    { label: "Evt", align: "center", width: 44 },
    { label: "Subject", align: "left", width: "10%" },
    { label: "Verb", align: "left", width: 68 },
    { label: "Object", align: "left", width: "10%" },
    { label: "Weapon", align: "left", width: "9%" },
    { label: "Type", align: "left", width: 66 },
    { label: "Std", align: "right", width: 76 },
    { label: "Std Mit", align: "right", width: 76 },
    { label: "Iso", align: "right", width: 76 },
    { label: "Iso Mit", align: "right", width: 76 },
    { label: "Apex Mit", align: "right", width: 76 },
    { label: "SHP Dmg", align: "right", width: 76 },
    { label: "HHP Dmg", align: "right", width: 76 },
    { label: "Crit", align: "center", width: 48 },
    { label: "Repair", align: "right", width: 76 },
    { label: "SHP Left", align: "right", width: 76 },
    { label: "HHP Left", align: "right", width: 76 },
    { label: "Polaron", align: "right", width: 76 },
    { label: "Polaron Mit", align: "right", width: 76 },
    { label: "Infusion", align: "right", width: 76 },
    { label: "Infusion Mit", align: "right", width: 76 },
  ];
  const compactColumns = new Set([8, 9, 10, 11, 12, 13, 14, 16, 17, 18, 19, 20, 21, 22]);

  const toDisplayRows = (rows: CombatLogCell[][]) =>
    rows.map((rowData) => {
      const fillLen = Math.max(0, columns.length - rowData.length);
      const row: CombatLogCell[] = [
        ...rowData.map((x, colIndex): CombatLogCell => {
          if (React.isValidElement(x)) return x;
          switch (typeof x) {
            case "string":
              return x;
            case "number":
              return compactColumns.has(colIndex) ? compactNumber(x) : x.toLocaleString();
            case "undefined":
              return "???";
            default:
              return `${x}`;
          }
        }),
        ...Array(fillLen).fill(""),
      ];
      return { cells: row };
    });

  const roundGroups: RoundRows[] = parsedData.battleLog.map((round, roundId) => {
    const roundStats = emptyStats();
    const repairRows = round.hullRepairs.map((event, repairId) => {
      const repairAmount = Number(event.hull_repaired) || 0;
      addStats(roundStats, { repairs: 1, repairAmount });
      return [
        roundId + 1,
        0,
        repairId + 1,
        shipCell(event.ship, parsedData, input, data),
        "REPAIR",
        "",
        "",
        "",
        "",
        "",
        "",
        "",
        "",
        "",
        "",
        "",
        event.hull_repaired,
        "",
        "",
      ];
    });

    const repairTimelineRows: TimelineRow[] = round.hullRepairs.map((event, repairId) => {
      const repairAmount = Number(event.hull_repaired) || 0;
      return {
        id: `${roundId + 1}-repair-${repairId + 1}`,
        tone: "repair",
        label: "REPAIR",
        subject: shipCell(event.ship, parsedData, input, data),
        detail: `Hull restored ${compactNumber(repairAmount)}`,
        chips: [<Chip key="repair" size="small" color="success" label={`+${compactNumber(repairAmount)}`} />],
      };
    });

    const meltTimelineRows: TimelineRow[] = (round.hullMelts ?? []).map((event, index) => {
      addStats(roundStats, { hullMelt: event.damage_taken_hhp, hullDamage: event.damage_taken_hhp });
      return {
        id: `${roundId + 1}-melt-${index + 1}`,
        tone: viewerShipIds.has(String(event.ship)) ? "outgoing" : viewerShipIds.has(String(event.target)) ? "incoming" : "neutral",
        label: "HULL MELT",
        subject: shipCell(event.ship, parsedData, input, data),
        object: shipCell(event.target, parsedData, input, data),
        detail: `Generated ${compactNumber(event.melt_hhp)} (${compactNumber(event.melt_percent * 100)}%), mitigated ${compactNumber(event.melt_mitigated_hhp)}, hull damage ${compactNumber(event.damage_taken_hhp)}, hull remaining ${compactNumber(event.remaining_hull)}`,
        chips: [<Chip key="melt" size="small" label={`HHP ${compactNumber(event.damage_taken_hhp)}`} />],
      };
    });
    const subRounds = round.subRounds.map((subround, subRoundId) => {
      const subStats = emptyStats();
      const timelineRows: TimelineRow[] = [];
      const rows = subround.events.flatMap((event, eventId) => {
          switch (event.type) {
            case "attack": {
              const weapon = lookupComponent(event.weapon, data);
              const weaponData = weapon?.component.data as ShipComponentWeapon | undefined;
              const weaponType = weaponData ? getWeaponDamageType(weaponData) : undefined;
              const channels = attackDamage(event);
              const standardDamage = roundTo2Digits(channels.standard);
              const isoDamage = roundTo2Digits(channels.iso);
              const appliedDamage = channels.landed;
              const mitigatedDamage = channels.mitigated;
              const generatedDamage = channels.total;
              const isOutgoing = viewerShipIds.has(String(event.ship));
              const isIncoming = viewerShipIds.has(String(event.target));
              addStats(subStats, {
                attacks: 1,
                triggers: event.triggers.length,
                crits: event.crit ? 1 : 0,
                shieldDamage: Number(event.damage_taken_shield) || 0,
                hullDamage: Number(event.damage_taken_hull) || 0,
                  polaronDamage: channels.polaron,
                  polaronMitigated: channels.polaronMitigated,
                  infusionDamage: channels.infusion,
                  infusionMitigated: channels.infusionMitigated,
              });
              timelineRows.push({
                id: `${roundId + 1}-${subRoundId + 1}-${eventId + 1}-attack`,
                tone: isOutgoing ? "outgoing" : isIncoming ? "incoming" : "neutral",
                label: event.crit ? "CRIT" : "ATTACK",
                subject: shipCell(event.ship, parsedData, input, data),
                object: shipCell(event.target, parsedData, input, data),
                detail: (
                  <Stack spacing={0.5}>
                    <Typography variant="body2" component="div">
                      {isOutgoing ? "Dealt" : isIncoming ? "Received" : "Applied"} {compactNumber(appliedDamage)} landed from {compactNumber(generatedDamage)} generated
                      {weapon?.displayName ? <> with {weapon.displayName}</> : null}
                    </Typography>
                    <Stack direction="row" spacing={1.25} useFlexGap flexWrap="wrap">
                      <Typography variant="caption" color="text.secondary">
                        Full: Std {compactNumber(standardDamage)} + Iso {compactNumber(isoDamage)}
                        {channels.polaron !== 0 ? <> + Polaron {compactNumber(channels.polaron)}</> : null}
                        {channels.infusion !== 0 ? <> + Infusion {compactNumber(channels.infusion)}</> : null}
                      </Typography>
                      <Typography variant="caption" color="text.secondary">
                        Mitigated: Std {compactNumber(event.damage_std_mitigated)}, Iso {compactNumber(event.damage_iso_mitigated)}, Apex/Crit {compactNumber(event.damage_apex_mitigated)}
                        {channels.polaron !== 0 ? <>, Polaron {compactNumber(channels.polaronMitigated)}</> : null}
                        {channels.infusion !== 0 ? <>, Infusion {compactNumber(channels.infusionMitigated)}</> : null}
                      </Typography>
                      <Typography variant="caption" color="text.secondary">
                        Landed: Shield {compactNumber(event.damage_taken_shield)}, Hull {compactNumber(event.damage_taken_hull)}
                      </Typography>
                    </Stack>
                  </Stack>
                ),
                chips: [
                  weaponType ? <Chip key="weapon" size="small" variant="outlined" label={weaponType} /> : null,
                  <Chip key="generated" size="small" variant="outlined" label={`Full ${compactNumber(generatedDamage)}`} />,
                  mitigatedDamage > 0 ? <Chip key="mitigated" size="small" variant="outlined" label={`Mit ${compactNumber(mitigatedDamage)}`} /> : null,
                  Number(event.damage_taken_shield) > 0 ? <Chip key="shield" size="small" label={`SHP ${compactNumber(event.damage_taken_shield)}`} /> : null,
                  Number(event.damage_taken_hull) > 0 ? <Chip key="hull" size="small" color={isIncoming ? "error" : "default"} label={`HHP ${compactNumber(event.damage_taken_hull)}`} /> : null,
                ].filter(Boolean) as React.ReactNode[],
              });
              event.triggers.forEach((trigger, triggerId) => {
                const ability = lookupBattleLogAbility(trigger.ability, trigger.officer, data);
                timelineRows.push({
                  id: `${roundId + 1}-${subRoundId + 1}-${eventId + 1}-trigger-${triggerId}`,
                  tone: "ability",
                  label: "TRIGGER",
                  subject: ability?.source === "officer" ? (
                    <CombatAssetLabel
                      data={data}
                      kind="officer"
                      id={Number(trigger.officer)}
                      label={ability?.sourceDisplayName || String(trigger.officer)}
                      size={30}
                    />
                  ) : ability?.sourceDisplayName || String(trigger.officer),
                  detail: ability?.abilityDisplayName || String(trigger.ability),
                  chips: [<Chip key="value" size="small" color="warning" label={compactNumber(trigger.value)} />],
                });
              });
              return [
                [
                  roundId + 1,
                  subRoundId + 1,
                  eventId + 1,
                  shipCell(event.ship, parsedData, input, data),
                  "ATTACK",
                  shipCell(event.target, parsedData, input, data),
                  weapon?.displayName,
                  weaponType,
                  standardDamage,
                  roundTo2Digits(event.damage_std_mitigated),
                  roundTo2Digits(event.damage_iso_unmitigated + event.damage_iso_mitigated),
                  roundTo2Digits(event.damage_iso_mitigated),
                  roundTo2Digits(event.damage_apex_mitigated),
                  event.damage_taken_shield,
                  event.damage_taken_hull,
                  event.crit ? "CRIT" : "",
                  "",
                  event.remaining_shield,
                  event.remaining_hull,
                  roundTo2Digits(channels.polaron),
                  roundTo2Digits(channels.polaronMitigated),
                  roundTo2Digits(channels.infusion),
                  roundTo2Digits(channels.infusionMitigated),
                ],
                ...event.triggers.map((trigger) => {
                  const ability = lookupBattleLogAbility(trigger.ability, trigger.officer, data);
                  return [
                    roundId + 1,
                    subRoundId + 1,
                    eventId + 1,
                    shipCell(event.ship, parsedData, input, data),
                    "TRIGGER",
                    ability?.source || "???",
                    ability?.source === "officer" ? (
                      <CombatAssetLabel
                        data={data}
                        kind="officer"
                        id={Number(trigger.officer)}
                        label={ability?.sourceDisplayName || String(trigger.officer)}
                        size={30}
                      />
                    ) : ability?.sourceDisplayName || trigger.officer,
                    ability?.abilityDisplayName || trigger.ability,
                    trigger.value,
                  ];
                }),
              ];
            }
            case "charge": {
              const weapon = lookupComponent(event.weapon, data);
              const weaponData = weapon?.component.data as ShipComponentWeapon | undefined;
              const weaponType = weaponData ? getWeaponDamageType(weaponData) : undefined;
              addStats(subStats, { charges: 1 });
              timelineRows.push({
                id: `${roundId + 1}-${subRoundId + 1}-${eventId + 1}-charge`,
                tone: "charge",
                label: "CHARGE",
                subject: shipCell(event.ship, parsedData, input, data),
                detail: weapon?.displayName ? `${weapon.displayName} charged to ${Math.round(event.charge * 100)}%` : `Weapon charged to ${Math.round(event.charge * 100)}%`,
                chips: [
                  weaponType ? <Chip key="weapon" size="small" variant="outlined" label={weaponType} /> : null,
                  <Chip key="charge" size="small" label={`${Math.round(event.charge * 100)}%`} />,
                ].filter(Boolean) as React.ReactNode[],
              });
              return [
                [
                  roundId + 1,
                  subRoundId + 1,
                  eventId + 1,
                  shipCell(event.ship, parsedData, input, data),
                  "CHARGE",
                  "",
                  weapon?.displayName,
                  weaponType,
                  `${Math.round(event.charge * 100)}%`,
                ],
              ];
            }
            case "ability": {
              const ability = lookupBattleLogAbility(event.ability, event.officer, data);
              addStats(subStats, { abilities: 1 });
              timelineRows.push({
                id: `${roundId + 1}-${subRoundId + 1}-${eventId + 1}-ability`,
                tone: "ability",
                label: "APPLY",
                subject: ability?.source === "officer" ? (
                  <CombatAssetLabel
                    data={data}
                    kind="officer"
                    id={Number(event.officer)}
                    label={ability?.sourceDisplayName || String(event.officer)}
                    size={30}
                  />
                ) : ability?.sourceDisplayName || String(event.officer),
                object: shipCell(event.ship, parsedData, input, data),
                detail: ability?.abilityDisplayName || String(event.ability),
                chips: [<Chip key="value" size="small" color="warning" label={compactNumber(event.value)} />],
              });
              return [
                [
                  roundId + 1,
                  subRoundId + 1,
                  eventId + 1,
                  shipCell(event.ship, parsedData, input, data),
                  "APPLY",
                  ability?.source || "???",
                  ability?.source === "officer" ? (
                    <CombatAssetLabel
                      data={data}
                      kind="officer"
                      id={Number(event.officer)}
                      label={ability?.sourceDisplayName || String(event.officer)}
                      size={30}
                    />
                  ) : ability?.sourceDisplayName || event.officer,
                  ability?.abilityDisplayName || event.ability,
                  event.value,
                ],
              ];
            }
            default:
              return [roundId + 1, subRoundId + 1, eventId + 1, "???", (event as any).type, "???"];
          }
        });
      addStats(roundStats, subStats);
      return { subRound: subRoundId + 1, rows, timelineRows, stats: subStats };
    });

    return { round: roundId + 1, repairRows, repairTimelineRows, meltTimelineRows, subRounds, stats: roundStats };
  });

  const StatChip = ({ label, value, color }: { label: string; value: React.ReactNode; color?: "default" | "primary" | "success" | "warning" }) => (
    <Chip size="small" color={color ?? "default"} variant={color ? "filled" : "outlined"} label={`${label}: ${value}`} />
  );

  const scrollToBattleTop = () => {
    document.getElementById("battle-round-top")?.scrollIntoView({ behavior: "smooth", block: "start" });
  };

  const scrollToBattleBottom = () => {
    document.getElementById("battle-round-bottom")?.scrollIntoView({ behavior: "smooth", block: "end" });
  };

  const openAllRounds = () => {
    setFocusedRound("");
    setOpenRounds(Object.fromEntries(roundGroups.map((round) => [round.round, true])));
  };

  const closeAllRounds = () => {
    setFocusedRound("");
    setOpenRounds({});
  };

  const goToRound = (roundNumber: number) => {
    setFocusedRound(roundNumber);
    setOpenRounds({ [roundNumber]: true });
    window.setTimeout(() => {
      document.getElementById(`battle-round-${roundNumber}`)?.scrollIntoView({ behavior: "smooth", block: "start" });
    }, 60);
  };

  return (
    <Stack id="battle-round-top" spacing={2} sx={{ maxWidth: "100%", overflow: "hidden" }}>
      <Box
        sx={{
          position: "sticky",
          top: { xs: 64, md: 68 },
          zIndex: 2,
          bgcolor: "background.default",
          borderBottom: "1px solid",
          borderColor: "divider",
          py: 1,
        }}
      >
        <Stack direction={{ xs: "column", sm: "row" }} spacing={1} justifyContent="space-between" alignItems={{ xs: "stretch", sm: "center" }}>
          <Box>
            <Stack direction="row" spacing={1} alignItems="center" useFlexGap flexWrap="wrap">
              <Typography variant="h6">Round Timeline</Typography>
              <Chip size="small" color="primary" label={`${roundGroups.length} rounds`} />
            </Stack>
            <Typography variant="body2" color="text.secondary">
              Blue is your outgoing damage, red is damage into your side, amber is abilities and status activity.
            </Typography>
          </Box>
          <Stack direction="row" spacing={1} useFlexGap flexWrap="wrap">
            <TextField
              select
              size="small"
              label="Go to round"
              value={focusedRound}
              onChange={(event) => {
                const roundNumber = Number(event.target.value);
                if (Number.isFinite(roundNumber) && roundNumber > 0) goToRound(roundNumber);
              }}
              sx={{ minWidth: 150 }}
            >
              {roundGroups.map((round) => (
                <MenuItem key={round.round} value={round.round}>
                  Round {round.round}
                </MenuItem>
              ))}
            </TextField>
            <Button
              size="small"
              variant="outlined"
              startIcon={<ExpandMoreIcon />}
              onClick={openAllRounds}
            >
              All rounds
            </Button>
            <Button
              size="small"
              variant="outlined"
              startIcon={<ExpandLessIcon />}
              onClick={closeAllRounds}
            >
              Close all
            </Button>
            <Button size="small" variant="outlined" startIcon={<VerticalAlignBottomIcon />} onClick={scrollToBattleBottom}>
              Bottom
            </Button>
          </Stack>
        </Stack>
        <Box sx={{ mt: 1, overflowX: "auto", pb: 0.5 }}>
          <Stack direction="row" spacing={0.75} sx={{ minWidth: "max-content" }}>
            {roundGroups.map((round) => {
              const isOpen = Boolean(openRounds[round.round]);
              const isFocused = focusedRound === round.round;
              return (
                <Button
                  key={round.round}
                  size="small"
                  variant={isOpen ? "contained" : "outlined"}
                  color={round.stats.hullDamage > 0 ? "warning" : "primary"}
                  onClick={() => goToRound(round.round)}
                  sx={{
                    minWidth: 58,
                    px: 1.25,
                    borderColor: isFocused ? "secondary.main" : undefined,
                    boxShadow: isFocused ? "0 0 0 2px rgba(255, 204, 102, 0.35)" : undefined,
                  }}
                >
                  R{round.round}
                </Button>
              );
            })}
          </Stack>
        </Box>
      </Box>

      {roundGroups.map((round) => (
        <Paper
          id={`battle-round-${round.round}`}
          key={round.round}
          variant="outlined"
          sx={{
            overflow: "hidden",
            borderRadius: 1,
            borderColor: openRounds[round.round] ? "primary.main" : "divider",
          }}
        >
          <Stack spacing={1.25}>
            <Button
              fullWidth
              onClick={() => setOpenRounds((current) => ({ ...current, [round.round]: !current[round.round] }))}
              endIcon={openRounds[round.round] ? <ExpandLessIcon /> : <ExpandMoreIcon />}
              sx={{
                justifyContent: "space-between",
                p: { xs: 1, md: 1.25 },
                borderRadius: 0,
                bgcolor: openRounds[round.round] ? "rgba(56, 189, 248, 0.10)" : "rgba(255, 255, 255, 0.025)",
              }}
            >
              <Typography variant="h6" sx={{ fontSize: { xs: "1rem", md: "1.15rem" }, color: "text.primary" }}>
                Round {round.round}
              </Typography>
              <Stack direction="row" spacing={0.75} useFlexGap flexWrap="wrap">
                <StatChip label="subrounds" value={round.subRounds.length} color="primary" />
                <StatChip label="attacks" value={round.stats.attacks} />
                <StatChip label="crits" value={round.stats.crits} />
                <StatChip label="SHP" value={compactNumber(round.stats.shieldDamage)} />
                <StatChip label="HHP" value={compactNumber(round.stats.hullDamage)} />
                {round.stats.hullMelt > 0 && <StatChip label="Hull Melt" value={compactNumber(round.stats.hullMelt)} />}
                {round.stats.polaronDamage > 0 && <StatChip label="Polaron" value={compactNumber(round.stats.polaronDamage)} />}
                {round.stats.infusionDamage > 0 && <StatChip label="Infusion" value={compactNumber(round.stats.infusionDamage)} />}
                {round.stats.repairs > 0 && <StatChip label="repair" value={compactNumber(round.stats.repairAmount)} color="success" />}
              </Stack>
            </Button>

            <Collapse in={Boolean(openRounds[round.round])} timeout="auto" unmountOnExit>
              <Stack spacing={1.25} sx={{ p: { xs: 1, md: 1.5 }, pt: 0 }}>
                {round.repairRows.length > 0 && (
                  <Box>
                    <Typography variant="subtitle2" sx={{ mb: 0.75 }}>
                      Hull Repairs
                    </Typography>
                    <Stack spacing={0.75}>
                      {round.repairTimelineRows.map((row) => (
                        <TimelineItem key={row.id} row={row} />
                      ))}
                    </Stack>
                  </Box>
                )}

                {round.meltTimelineRows.length > 0 && <Box>
                  <Typography variant="subtitle2" sx={{ mb: 0.75 }}>Hull Melt</Typography>
                  <Stack spacing={0.75}>{round.meltTimelineRows.map(row => <TimelineItem key={row.id} row={row} />)}</Stack>
                </Box>}
                {round.subRounds.map((subround) => (
                  <Box key={`${round.round}-${subround.subRound}`} sx={{ borderTop: "1px solid", borderColor: "divider", pt: 1.25 }}>
                    <Stack direction={{ xs: "column", md: "row" }} alignItems={{ xs: "flex-start", md: "center" }} justifyContent="space-between" spacing={1} sx={{ mb: 0.75 }}>
                      <Typography variant="subtitle2">Subround {subround.subRound}</Typography>
                      <Stack direction="row" spacing={0.75} useFlexGap flexWrap="wrap">
                        <StatChip label="attacks" value={subround.stats.attacks} color={subround.stats.attacks ? "warning" : undefined} />
                        <StatChip label="abilities" value={subround.stats.abilities + subround.stats.triggers} />
                        <StatChip label="charges" value={subround.stats.charges} />
                        <StatChip label="crits" value={subround.stats.crits} />
                        <StatChip label="SHP" value={compactNumber(subround.stats.shieldDamage)} />
                        <StatChip label="HHP" value={compactNumber(subround.stats.hullDamage)} />
                        {subround.stats.polaronDamage > 0 && <StatChip label="Polaron" value={compactNumber(subround.stats.polaronDamage)} />}
                        {subround.stats.polaronMitigated > 0 && <StatChip label="Polaron Mit" value={compactNumber(subround.stats.polaronMitigated)} />}
                        {subround.stats.infusionDamage > 0 && <StatChip label="Infusion" value={compactNumber(subround.stats.infusionDamage)} />}
                        {subround.stats.infusionMitigated > 0 && <StatChip label="Infusion Mit" value={compactNumber(subround.stats.infusionMitigated)} />}
                      </Stack>
                    </Stack>
                    <Stack spacing={0.75}>
                      {subround.timelineRows.map((row) => (
                        <TimelineItem key={row.id} row={row} />
                      ))}
                    </Stack>
                    <Box sx={{ mt: 1 }}>
                      <Button
                        size="small"
                        variant="outlined"
                        onClick={() =>
                          setOpenParserRows((current) => ({
                            ...current,
                            [`${round.round}-${subround.subRound}`]: !current[`${round.round}-${subround.subRound}`],
                          }))
                        }
                      >
                        {openParserRows[`${round.round}-${subround.subRound}`] ? "Hide parser rows" : "Show parser rows"}
                      </Button>
                      <Collapse in={Boolean(openParserRows[`${round.round}-${subround.subRound}`])} timeout="auto" unmountOnExit>
                        <Box sx={{ mt: 1 }}>
                          <CombatLogTable columns={columns} data={toDisplayRows(subround.rows)} maxHeight="min(420px, 58vh)" />
                        </Box>
                      </Collapse>
                    </Box>
                  </Box>
                ))}
              </Stack>
            </Collapse>
          </Stack>
        </Paper>
      ))}
      <Stack id="battle-round-bottom" direction="row" justifyContent="flex-end">
        <Button size="small" variant="outlined" startIcon={<VerticalAlignTopIcon />} onClick={scrollToBattleTop}>
          Top
        </Button>
      </Stack>
    </Stack>
  );
};
