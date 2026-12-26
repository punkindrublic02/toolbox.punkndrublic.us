import * as React from "react";
import { useMemo, useState } from "react";
import {
  Box,
  Chip,
  FormControl,
  InputLabel,
  MenuItem,
  Select,
  SelectChangeEvent,
  Stack,
  Typography,
} from "@mui/material";
import {
  CombatLogParsedData,
  GameData,
  lookupBattleLogAbility,
  lookupTranslation,
  RawCombatLog,
} from "../util/combatLog";
import { getStats } from "../util/combatLogStats";
import { roundTo2Digits, shortNumber } from "../util/format";

export interface DamageGraphProps {
  parsedData: CombatLogParsedData;
  input: RawCombatLog;
  data: GameData;
  raw_json: boolean;
}

type BarSegment = {
  label: string;
  value: number;
  color: string;
};

const colorStd = "#22d3ee";
const colorIso = "#a78bfa";
const colorMitigated = "#64748b";
const colorShield = "#38bdf8";
const colorHull = "#f97316";
const colorHit = "#14b8a6";
const colorCrit = "#facc15";
const colorDirect = "#fb7185";
const colorRepair = "#34d399";

const addStateValueType = 67;
const battleState = {
  burning: 2,
  hullBreach: 4,
  morale: 8,
};

const safeNumber = (value: number) => (Number.isFinite(value) && value > 0 ? value : 0);
const safeRatio = (value: number, total: number) => (total > 0 ? safeNumber(value) / total : 0);
const percent = (value: number, total = 1) => `${roundTo2Digits(100 * safeRatio(value, total))}%`;
const multiplier = (value: number, base: number) =>
  base > 0 && Number.isFinite(value / base) ? `x${roundTo2Digits(value / base)}` : "n/a";

function statSum<T>(samples: T[], predicate: (sample: T) => boolean, selector: (sample: T) => number) {
  return safeNumber(getStats(samples as any, predicate as any, selector as any).sum);
}

function normalizeSegments(segments: BarSegment[]) {
  const total = segments.reduce((sum, segment) => sum + safeNumber(segment.value), 0);
  return {
    total,
    segments: segments.map((segment) => ({
      ...segment,
      value: safeNumber(segment.value),
      pct: safeRatio(segment.value, total),
    })),
  };
}

function StackedBar({ segments }: { segments: BarSegment[] }) {
  const normalized = normalizeSegments(segments);

  return (
    <Box>
      <Box
        sx={{
          display: "flex",
          height: 18,
          overflow: "hidden",
          borderRadius: 1,
          bgcolor: "rgba(148, 163, 184, 0.18)",
          border: "1px solid rgba(148, 163, 184, 0.22)",
        }}
      >
        {normalized.segments.map((segment) =>
          segment.value > 0 ? (
            <Box
              key={segment.label}
              title={`${segment.label}: ${shortNumber(segment.value)} (${percent(segment.value, normalized.total)})`}
              sx={{
                width: `${Math.max(segment.pct * 100, 1.5)}%`,
                bgcolor: segment.color,
                minWidth: segment.pct > 0 ? 3 : 0,
              }}
            />
          ) : null,
        )}
      </Box>
      <Stack direction="row" flexWrap="wrap" gap={1} mt={1}>
        {normalized.segments.map((segment) => (
          <Stack
            key={segment.label}
            direction="row"
            spacing={0.75}
            alignItems="center"
            sx={{ minWidth: 132 }}
          >
            <Box sx={{ width: 9, height: 9, borderRadius: "50%", bgcolor: segment.color }} />
            <Typography variant="caption" color="text.secondary">
              {segment.label}: {shortNumber(segment.value)} ({percent(segment.value, normalized.total)})
            </Typography>
          </Stack>
        ))}
      </Stack>
    </Box>
  );
}

function MetricCard({
  label,
  value,
  sublabel,
}: {
  label: string;
  value: string;
  sublabel?: string;
}) {
  return (
    <Box
      sx={{
        p: 1.25,
        borderRadius: 1,
        bgcolor: "rgba(15, 23, 42, 0.64)",
        border: "1px solid rgba(148, 163, 184, 0.18)",
        minWidth: 0,
      }}
    >
      <Typography variant="caption" color="text.secondary" sx={{ display: "block" }}>
        {label}
      </Typography>
      <Typography variant="h6" sx={{ lineHeight: 1.15, fontWeight: 700 }}>
        {value}
      </Typography>
      {sublabel ? (
        <Typography variant="caption" color="text.secondary">
          {sublabel}
        </Typography>
      ) : null}
    </Box>
  );
}

function ChartPanel({
  title,
  subtitle,
  children,
}: {
  title: string;
  subtitle: string;
  children: React.ReactNode;
}) {
  return (
    <Box
      sx={{
        p: 2,
        borderRadius: 1,
        bgcolor: "rgba(2, 6, 23, 0.42)",
        border: "1px solid rgba(125, 211, 252, 0.16)",
        minWidth: 0,
      }}
    >
      <Typography variant="subtitle1" sx={{ fontWeight: 700 }}>
        {title}
      </Typography>
      <Typography variant="body2" color="text.secondary" mb={2}>
        {subtitle}
      </Typography>
      {children}
    </Box>
  );
}

function effectKind(text: string) {
  const lower = text
    .replace(/<[^>]+>/g, " ")
    .replace(/\{[^}]+\}/g, " ")
    .toLowerCase();
  if (/\bburning\b|\bburn\b|\bon fire\b/.test(lower)) return "burning";
  if (/\bhull breach\b|\bbreach\b|\bbreached\b/.test(lower)) return "hullBreach";
  if (/\bmorale\b/.test(lower)) return "morale";
  return "";
}

function findOfficerAbility(data: GameData, officerId: number, abilityId?: number): any | undefined {
  const officer = (data.officer as any)[officerId];
  if (!officer) return undefined;
  if (officer.captain_ability?.id === abilityId) return officer.captain_ability;
  if (officer.ability?.id === abilityId) return officer.ability;
  if (officer.below_decks_ability?.id === abilityId) return officer.below_decks_ability;
  return undefined;
}

function officerTooltipText(data: GameData, officerId: number) {
  const officer = (data.officer as any)[officerId];
  if (!officer) return "";

  return [
    lookupTranslation(data.translations.officer_names, officer.loca_id, "officer_name"),
    lookupTranslation(data.translations.officers, officer.loca_id, "officer_tooltip_description"),
    lookupTranslation(data.translations.officers, officer.loca_id, "offcier_tooltip_description_short"),
    lookupTranslation(data.translations.officers, officer.loca_id, "officer_tooltip_description_short"),
  ]
    .filter(Boolean)
    .join(" ");
}

function abilityText(data: GameData, ability: any) {
  if (!ability) return "";

  return [
    lookupTranslation(data.translations.officer_buffs, ability.loca_id, "officer_ability_name"),
    lookupTranslation(data.translations.officers, ability.loca_id, "officer_tooltip_description"),
    lookupTranslation(data.translations.officers, ability.loca_id, "offcier_tooltip_description_short"),
    lookupTranslation(data.translations.officers, ability.loca_id, "officer_tooltip_description_short"),
  ]
    .filter(Boolean)
    .join(" ");
}

function abilityHasState(ability: any, state: number) {
  if (!ability) return false;

  const values = Array.isArray(ability.values) ? ability.values : [];
  const numericValues = [
    Number(ability.value_type),
    ...values.flatMap((value: any) => [
      Number(value?.value),
      Number(value?.chance),
      Number(value?.state),
      Number(value?.mod_value),
    ]),
  ].filter(Number.isFinite);

  if (Number(ability.value_type) === addStateValueType && numericValues.includes(state)) return true;
  return numericValues.some((value) => value > 0 && value < 256 && (Math.trunc(value) & state) === state);
}

function effectKindFromAbility(data: GameData, officerId: number, abilityId: number, fallbackLabel: string) {
  const ability = findOfficerAbility(data, officerId, abilityId);
  const textKind = effectKind([fallbackLabel, abilityText(data, ability), officerTooltipText(data, officerId)].join(" "));
  if (textKind) return textKind;
  if (abilityHasState(ability, battleState.burning)) return "burning";
  if (abilityHasState(ability, battleState.hullBreach)) return "hullBreach";
  if (abilityHasState(ability, battleState.morale)) return "morale";

  return "";
}

function selectedOfficerIds(currentShip: CombatLogParsedData["allShips"][number] | undefined) {
  return new Set(
    (currentShip?.officers ?? [])
      .map((officer) => Number(officer?.id))
      .filter((officerId) => Number.isFinite(officerId) && officerId > 0),
  );
}

function stateHas(state: number | undefined, flag: number) {
  return Number.isFinite(state) && !!(Number(state) & flag);
}

function uniqueLabels(labels: string[]) {
  return [...new Set(labels.filter(Boolean))].slice(0, 4).join(" | ");
}

export const DamageGraph = ({ parsedData, data }: DamageGraphProps) => {
  const ships = parsedData.allShips;
  const [currentShipId, setCurrentShipId] = useState(ships[0]?.shipId ?? 0);
  const currentShip = ships.find((ship) => ship.shipId === currentShipId) ?? ships[0];

  const metrics = useMemo(() => {
    const damageOut = parsedData.stats.ships[currentShip?.shipId ?? 0]?.damageOut ?? [];
    const attacks = statSum(damageOut, () => true, () => 1);
    const hits = statSum(damageOut, (sample: any) => !sample.crit, () => 1);
    const crits = statSum(damageOut, (sample: any) => sample.crit, () => 1);
    const hitBaseDmg = statSum(
      damageOut,
      (sample: any) => !sample.crit,
      (sample: any) => (safeNumber(sample.base_min) + safeNumber(sample.base_max)) / 2,
    );
    const critBaseDmg = statSum(
      damageOut,
      (sample: any) => sample.crit,
      (sample: any) => (safeNumber(sample.base_min) + safeNumber(sample.base_max)) / 2,
    );
    const hitStdDmg = statSum(damageOut, (sample: any) => !sample.crit, (sample: any) => sample.std_damage);
    const critStdDmg = statSum(damageOut, (sample: any) => sample.crit, (sample: any) => sample.std_damage);
    const stdDamage = hitStdDmg + critStdDmg;
    const stdMitigated = statSum(damageOut, () => true, (sample: any) => sample.std_mitigated);
    const isoDamage = statSum(damageOut, () => true, (sample: any) => sample.iso_damage);
    const isoMitigated = statSum(damageOut, () => true, (sample: any) => sample.iso_mitigated);
    const polaronDamage = statSum(damageOut, () => true, (sample: any) => sample.polaron_damage);
    const polaronMitigated = statSum(damageOut, () => true, (sample: any) => sample.polaron_mitigated);
    const infusionDamage = statSum(damageOut, () => true, (sample: any) => sample.infusion_damage);
    const infusionMitigated = statSum(damageOut, () => true, (sample: any) => sample.infusion_mitigated);
    const apexMitigated = statSum(damageOut, () => true, (sample: any) => sample.apex_mitigated);
    const shpDamage = statSum(damageOut, () => true, (sample: any) => sample.shp);
    const hhpDamage = statSum(damageOut, () => true, (sample: any) => sample.hhp);
    const directHullLoss = (parsedData.stats.ships[currentShip?.shipId ?? 0]?.hhpChange ?? [])
      .filter((sample) => sample.diff < 0)
      .reduce((sum, sample) => sum + Math.abs(sample.diff), 0);
    const directHullGain = (parsedData.stats.ships[currentShip?.shipId ?? 0]?.hhpChange ?? [])
      .filter((sample) => sample.diff > 0)
      .reduce((sum, sample) => sum + sample.diff, 0);
    const directShieldLoss = (parsedData.stats.ships[currentShip?.shipId ?? 0]?.shpChange ?? [])
      .filter((sample) => sample.diff < 0)
      .reduce((sum, sample) => sum + Math.abs(sample.diff), 0);
    const directShieldGain = (parsedData.stats.ships[currentShip?.shipId ?? 0]?.shpChange ?? [])
      .filter((sample) => sample.diff > 0)
      .reduce((sum, sample) => sum + sample.diff, 0);
    const hullMelts = parsedData.battleLog.flatMap((round, roundIndex) =>
      (round.hullMelts ?? []).map((melt) => ({ ...melt, round: roundIndex + 1 })),
    );
    const outgoingHullMelt = hullMelts
      .filter((melt) => melt.ship === currentShip?.shipId)
      .reduce((sum, melt) => sum + safeNumber(melt.damage_taken_hhp), 0);
    const incomingHullMelt = hullMelts
      .filter((melt) => melt.target === currentShip?.shipId)
      .reduce((sum, melt) => sum + safeNumber(melt.damage_taken_hhp), 0);
    const generatedHullMelt = hullMelts.filter(melt => melt.ship === currentShip?.shipId).reduce((sum, melt) => sum + safeNumber(melt.melt_hhp), 0);
    const mitigatedHullMelt = hullMelts.filter(melt => melt.ship === currentShip?.shipId).reduce((sum, melt) => sum + safeNumber(melt.melt_mitigated_hhp), 0);

    const statusCounters = {
      burning: { count: 0, labels: [] as string[] },
      hullBreach: { count: 0, labels: [] as string[] },
      morale: { count: 0, labels: [] as string[] },
    };
    const currentOfficerIds = selectedOfficerIds(currentShip);
    const belongsToCurrentShip = (abilityEvent: any, parentEvent: any) =>
      abilityEvent.ship === currentShip?.shipId ||
      parentEvent?.ship === currentShip?.shipId ||
      currentOfficerIds.has(Number(abilityEvent.officer)) ||
      currentOfficerIds.has(Number(abilityEvent.ability));

    parsedData.battleLog.forEach((round) => {
      round.subRounds.forEach((subRound) => {
        subRound.events.forEach((event) => {
          const abilityEvents =
            event.type === "ability"
              ? [event]
              : event.type === "attack" &&
                  (event.ship === currentShip?.shipId ||
                    event.triggers?.some((trigger: any) => belongsToCurrentShip(trigger, event)))
                ? event.triggers
                : [];

          abilityEvents.forEach((abilityEvent) => {
            if (!belongsToCurrentShip(abilityEvent, event)) return;

            const candidates = [
              { officerId: Number(abilityEvent.officer), abilityId: Number(abilityEvent.ability) },
              { officerId: Number(abilityEvent.ability), abilityId: Number(abilityEvent.officer) },
            ].filter((candidate) => currentOfficerIds.has(candidate.officerId));

            const candidate =
              candidates.find((item) => findOfficerAbility(data, item.officerId, item.abilityId)) ??
              candidates[0];
            if (!candidate) return;

            const ability =
              lookupBattleLogAbility(candidate.abilityId, candidate.officerId, data) ??
              lookupBattleLogAbility(candidate.officerId, candidate.abilityId, data);
            const officer = (data.officer as any)[candidate.officerId];
            const officerName =
              lookupTranslation(data.translations.officer_names, officer?.loca_id, "officer_name") ??
              String(candidate.officerId);
            const label = `${ability?.sourceDisplayName ?? officerName}: ${
              ability?.abilityDisplayName ?? candidate.abilityId
            }`;
            const kind = effectKindFromAbility(data, candidate.officerId, candidate.abilityId, label);
            if (!kind) return;
            statusCounters[kind as keyof typeof statusCounters].count += 1;
            statusCounters[kind as keyof typeof statusCounters].labels.push(label);
          });
        });
      });
    });

    const selectedState = Number(currentShip?.fleetInfo?.state);
    if (statusCounters.burning.count === 0 && stateHas(selectedState, battleState.burning)) {
      statusCounters.burning.count = 1;
      statusCounters.burning.labels.push("Selected ship state flag: Burning");
    }
    if (statusCounters.hullBreach.count === 0 && stateHas(selectedState, battleState.hullBreach)) {
      statusCounters.hullBreach.count = 1;
      statusCounters.hullBreach.labels.push("Selected ship state flag: Hull breach");
    }
    if (statusCounters.morale.count === 0 && stateHas(selectedState, battleState.morale)) {
      statusCounters.morale.count = 1;
      statusCounters.morale.labels.push("Selected ship state flag: Morale");
    }

    const maxHull =
      safeNumber(currentShip?.fleetInfo.ship_hps?.[currentShip.infoId]) ||
      safeNumber(currentShip?.fleetData.max_ship_hps?.[currentShip.infoIndex]);
    const estimatedBurnPerTick = maxHull * 0.01;
    const likelyBurnTicks =
      statusCounters.burning.count > 0 ? Math.max(0, parsedData.battleLog.length - 1) : 0;
    const estimatedBurnDamage = estimatedBurnPerTick * likelyBurnTicks;
    const totalDamage = stdDamage + isoDamage + polaronDamage + infusionDamage + generatedHullMelt;
    const totalMitigated = Math.min(totalDamage, stdMitigated + isoMitigated + apexMitigated + polaronMitigated + infusionMitigated + mitigatedHullMelt);
    const totalApplied = shpDamage + hhpDamage + outgoingHullMelt;

    return {
      attacks,
      hits,
      crits,
      hitBaseDmg,
      critBaseDmg,
      hitStdDmg,
      critStdDmg,
      stdDamage,
      stdMitigated,
      isoDamage,
      isoMitigated,
      polaronDamage,
      polaronMitigated,
      infusionDamage,
      infusionMitigated,
      shpDamage,
      hhpDamage,
      directHullLoss,
      directHullGain,
      directShieldLoss,
      directShieldGain,
      outgoingHullMelt,
      generatedHullMelt,
      incomingHullMelt,
      statusCounters,
      estimatedBurnPerTick,
      likelyBurnTicks,
      estimatedBurnDamage,
      totalDamage,
      totalMitigated,
      totalApplied,
    };
  }, [parsedData, currentShip?.shipId]);

  if (!currentShip) {
    return (
      <Box sx={{ p: 2 }}>
        <Typography color="text.secondary">No ship damage data was parsed for this battle.</Typography>
      </Box>
    );
  }

  return (
    <Box sx={{ display: "grid", gap: 2 }}>
      <FormControl fullWidth size="small">
        <InputLabel id="damage-graph-ship-label">Ship</InputLabel>
        <Select
          labelId="damage-graph-ship-label"
          id="damage-graph-ship-select"
          value={`${currentShip.shipId}`}
          label="Ship"
          onChange={(event: SelectChangeEvent) => setCurrentShipId(Number(event.target.value))}
        >
          {ships.map((ship) => (
            <MenuItem value={`${ship.shipId}`} key={ship.shipId}>
              {ship.displayName}
            </MenuItem>
          ))}
        </Select>
      </FormControl>

      <Box
        sx={{
          display: "grid",
          gridTemplateColumns: { xs: "1fr", md: "repeat(4, minmax(0, 1fr))" },
          gap: 1,
        }}
      >
        <MetricCard
          label="Shots"
          value={`${metrics.attacks}`}
          sublabel={`${metrics.hits} hits / ${metrics.crits} crits`}
        />
        <MetricCard
          label="Crit Rate"
          value={percent(metrics.crits, metrics.attacks)}
          sublabel="all parsed outgoing attacks"
        />
        <MetricCard
          label="Total Damage"
          value={shortNumber(metrics.totalDamage)}
          sublabel={`Applied ${shortNumber(metrics.totalApplied)}`}
        />
        <MetricCard
          label="Observed Iso Ratio"
          value={multiplier(metrics.isoDamage, metrics.stdDamage)}
          sublabel="iso damage vs standard damage"
        />
      </Box>

      <Box sx={{ display: "grid", gridTemplateColumns: { xs: "1fr", lg: "1fr 1fr" }, gap: 2 }}>
        <ChartPanel
          title="Damage Mix"
          subtitle="What this ship generated before mitigation."
        >
          <Stack spacing={2}>
            <Stack direction="row" flexWrap="wrap" gap={1}>
              <Chip size="small" label={`Hit mult ${multiplier(metrics.hitStdDmg, metrics.hitBaseDmg)}`} />
              <Chip size="small" label={`Crit mult ${multiplier(metrics.critStdDmg, metrics.critBaseDmg)}`} />
            </Stack>
            <StackedBar
              segments={[
                { label: "Standard", value: metrics.stdDamage, color: colorStd },
                { label: "Isolytic", value: metrics.isoDamage, color: colorIso },
                { label: "Polaron", value: metrics.polaronDamage, color: "#f472b6" },
                { label: "Infusion", value: metrics.infusionDamage, color: "#34d399" },
                  { label: "Hull melt", value: metrics.generatedHullMelt, color: "#f43f5e" },
              ]}
            />
            <StackedBar
              segments={[
                { label: "Hit std", value: metrics.hitStdDmg, color: colorHit },
                { label: "Crit std", value: metrics.critStdDmg, color: colorCrit },
              ]}
            />
          </Stack>
        </ChartPanel>

        <ChartPanel
          title="Mitigation And Result"
          subtitle="How much damage was stopped and where the rest landed."
        >
          <Stack spacing={2}>
            <StackedBar
              segments={[
                { label: "Mitigated", value: metrics.totalMitigated, color: colorMitigated },
                { label: "Applied", value: metrics.totalApplied, color: "#e2e8f0" },
              ]}
            />
            <StackedBar
              segments={[
                { label: "Shield", value: metrics.shpDamage, color: colorShield },
                { label: "Hull", value: metrics.hhpDamage + metrics.outgoingHullMelt, color: colorHull },
              ]}
            />
            <Box
              sx={{
                display: "grid",
                gridTemplateColumns: "repeat(2, minmax(0, 1fr))",
                gap: 1,
              }}
            >
              <MetricCard
                label="Std Mitigation"
                value={percent(metrics.stdMitigated, metrics.stdDamage)}
                sublabel={shortNumber(metrics.stdMitigated)}
              />
              <MetricCard
                label="Iso Mitigation"
                value={percent(metrics.isoMitigated, metrics.isoDamage)}
                sublabel={shortNumber(metrics.isoMitigated)}
              />
              <MetricCard
                label="Polaron Mitigation"
                value={percent(metrics.polaronMitigated, metrics.polaronDamage)}
                sublabel={shortNumber(metrics.polaronMitigated)}
              />
              <MetricCard
                label="Infusion Mitigation"
                value={percent(metrics.infusionMitigated, metrics.infusionDamage)}
                sublabel={shortNumber(metrics.infusionMitigated)}
              />
            </Box>
          </Stack>
        </ChartPanel>
      </Box>

      <ChartPanel
        title="Status Effects"
        subtitle="Burning, hull breach, and morale matter more as rounds increase; measured damage is separated from rule-based estimates."
      >
        <Box sx={{ display: "grid", gridTemplateColumns: { xs: "1fr", md: "repeat(3, minmax(0, 1fr))" }, gap: 1 }}>
          <MetricCard
            label="Burning"
            value={`${metrics.statusCounters.burning.count} seen`}
            sublabel={
              metrics.statusCounters.burning.count
                ? `${shortNumber(metrics.estimatedBurnPerTick)} per tick estimate`
                : "No burn evidence on selected ship"
            }
          />
          <MetricCard
            label="Hull Breach"
            value={`${metrics.statusCounters.hullBreach.count} seen`}
            sublabel={`${metrics.crits} outgoing crit opportunities`}
          />
          <MetricCard
            label="Morale"
            value={`${metrics.statusCounters.morale.count} seen`}
            sublabel={`${metrics.attacks} outgoing attack opportunities`}
          />
        </Box>

        <Box sx={{ mt: 2 }}>
          <StackedBar
            segments={[
              { label: "Weapon hull", value: metrics.hhpDamage, color: colorHull },
              { label: "Direct hull loss", value: metrics.directHullLoss, color: colorDirect },
              { label: "Hull melt out", value: metrics.outgoingHullMelt, color: "#f43f5e" },
              { label: "Rule burn estimate", value: metrics.estimatedBurnDamage, color: "#fb923c" },
            ]}
          />
        </Box>

        <Box sx={{ mt: 2, display: "grid", gridTemplateColumns: { xs: "1fr", md: "repeat(2, minmax(0, 1fr))" }, gap: 1 }}>
          <MetricCard
            label="Direct HP Movement"
            value={`${shortNumber(metrics.directHullLoss + metrics.directShieldLoss)} loss`}
            sublabel={`${shortNumber(metrics.directHullGain + metrics.directShieldGain)} restored outside attack rows`}
          />
          <MetricCard
            label="Hull Melt Events"
            value={`${shortNumber(metrics.outgoingHullMelt)} out`}
            sublabel={`${shortNumber(metrics.incomingHullMelt)} into selected ship`}
          />
        </Box>

        <Stack spacing={0.75} mt={2}>
          {metrics.statusCounters.burning.labels.length ? (
            <Typography variant="caption" color="text.secondary">
              Burning evidence: {uniqueLabels(metrics.statusCounters.burning.labels)}
            </Typography>
          ) : null}
          {metrics.statusCounters.hullBreach.labels.length ? (
            <Typography variant="caption" color="text.secondary">
              Hull breach evidence: {uniqueLabels(metrics.statusCounters.hullBreach.labels)}
            </Typography>
          ) : null}
          {metrics.statusCounters.morale.labels.length ? (
            <Typography variant="caption" color="text.secondary">
              Morale evidence: {uniqueLabels(metrics.statusCounters.morale.labels)}
            </Typography>
          ) : null}
        </Stack>
      </ChartPanel>
    </Box>
  );
};
