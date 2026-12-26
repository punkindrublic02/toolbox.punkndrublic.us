import * as React from "react";
import { useState } from "react";
import AutoSizer from "react-virtualized-auto-sizer";
import { ComposedChart, Line, XAxis, YAxis, CartesianGrid, Tooltip, Legend } from "recharts";
import {
  Card,
  CardContent,
  Collapse,
  Typography,
  Grid,
  TextField,
  Button,
  MenuItem,
  List,
  ListItem,
  ListItemText,
  ListItemIcon,
} from "@mui/material";
import {
  BuffLookupResult,
  CombatLogParsedData,
  CombatLogShip,
  GameData,
  getShipName,
  lookupBuff,
  lookupComponent,
  RawCombatLog,
} from "../util/combatLog";
import {
  CombatLogTime,
  DamageSample,
  HitPointSample,
  HitPointChangeSample,
  ShipStats,
  EmptyEventSample,
  shotsOut,
  stdDamageMultiplierTotal,
  stdDamageMultiplierStats,
  average,
  stdMitigationStats,
  isoMitigationStats,
  Stats as CombatLogStats,
  isoDamageMultiplierStats,
  apexMitigationTotal,
  apexMitigationStats,
  getStats,
} from "../util/combatLogStats";
import { CombatLogTable } from "./CombatLogTable";
import { shortNumber } from "../util/format";

export interface StatsProps {
  parsedData: CombatLogParsedData;
  input: RawCombatLog;
  data: GameData;
  raw_json: boolean;
}

const formatPercentage = (x: number) => (!Number.isFinite(x) ? "" : `${(100 * x).toFixed(3)}%`);
const formatMultiplier = (x: number) => (!Number.isFinite(x) ? "" : `${x.toFixed(4)}`);
const formatNumber = (x: number) => (!Number.isFinite(x) ? "" : shortNumber(x));

interface TableProps {
  ship: CombatLogShip;
  parsedData: CombatLogParsedData;
  raw_json: boolean;
}

const row = (s: CombatLogStats, format: (x: number) => string) => [
  formatNumber(s.count),
  format(s.min),
  s.count > 0 ? format(s.sum / s.count) : "",
  format(s.max),
];

const rowWithTf = (s: CombatLogStats, f: (x: number) => number, format: (x: number) => string) => {
  const min = f(s.min);
  const max = f(s.max);
  const avg = s.count > 0 ? f(s.sum / s.count) : NaN;
  return [
    formatNumber(s.count),
    format(max > min ? min : max),
    format(avg),
    format(max > min ? max : min),
  ];
};

const Content = ({ ship, parsedData, raw_json }: TableProps) => {
  const avgIsoMultiplier = average(isoDamageMultiplierStats(ship, parsedData));
  const avgApexMitigation = average(apexMitigationStats(ship, parsedData));
  const shipStats = parsedData.stats.ships[ship.shipId];
  const channels = [
    { label: "Standard", damage: (x: DamageSample) => x.std_damage, mitigated: (x: DamageSample) => x.std_mitigated },
    { label: "Isolytic", damage: (x: DamageSample) => x.iso_damage, mitigated: (x: DamageSample) => x.iso_mitigated },
    { label: "Polaron", damage: (x: DamageSample) => x.polaron_damage, mitigated: (x: DamageSample) => x.polaron_mitigated },
    { label: "Infusion", damage: (x: DamageSample) => x.infusion_damage, mitigated: (x: DamageSample) => x.infusion_mitigated },
  ];

  return (
    <>
      <Grid size={{ xs: 12 }}>
        <h2>Damage breakdown</h2>
        {([['Outgoing', shipStats.damageOut, shipStats.hullMeltOut ?? []], ['Incoming', shipStats.damageIn, shipStats.hullMeltIn ?? []]] as const).map(([direction, samples, melts]) => (
          <React.Fragment key={direction}>
            <h3>{direction} damage</h3>
            <CombatLogTable raw_json={raw_json} columns={[
              { label: 'Channel', align: 'left' },
              { label: 'Hits', align: 'right' },
              { label: 'Generated', align: 'right' },
              { label: 'Mitigated', align: 'right' },
              { label: 'Mitigation %', align: 'right' },
            ]} data={channels.map(({label, damage, mitigated}) => {
              const generated = getStats(samples, () => true, damage).sum;
              const blocked = getStats(samples, () => true, mitigated).sum;
              return { cells: [label, formatNumber(samples.filter(x => damage(x) >= 1).length), formatNumber(generated), formatNumber(blocked), formatPercentage(generated >= 1 ? blocked / generated : NaN)] };
            }).concat(melts.length ? [{ cells: ['Hull melt', formatNumber(melts.length), formatNumber(melts.reduce((sum, x) => sum + x.melt_hhp, 0)), formatNumber(melts.reduce((sum, x) => sum + x.melt_mitigated_hhp, 0)), formatPercentage(melts.reduce((sum, x) => sum + x.melt_mitigated_hhp, 0) / melts.reduce((sum, x) => sum + x.melt_hhp, 0))] }] : [])} />
            <p>Total generated damage: {formatNumber(getStats(samples, () => true, x => x.hhp + x.shp + x.std_mitigated + x.iso_mitigated + x.apex_mitigated + x.polaron_mitigated + x.infusion_mitigated).sum + melts.reduce((sum, x) => sum + x.melt_hhp, 0))} · Shield damage: {formatNumber(getStats(samples, () => true, x => x.shp).sum)} · Hull damage: {formatNumber(getStats(samples, () => true, x => x.hhp).sum + melts.reduce((sum, x) => sum + x.damage_taken_hhp, 0))} · Apex mitigated: {formatNumber(getStats(samples, () => true, x => x.apex_mitigated).sum)}</p>
          </React.Fragment>
        ))}
      </Grid>
      <Grid size={{ xs: 12 }}>
        <h2>Standard damage</h2>
        <CombatLogTable
          raw_json={raw_json}
          columns={[
            { label: "Stat", align: "left" },
            { label: "Samples", align: "left" },
            { label: "Min", align: "left" },
            { label: "Average", align: "left" },
            { label: "Max", align: "left" },
          ]}
          data={[
            {
              cells: [
                "Std damage multiplier: (actual std damage / weapon base damage), assuming MIN base roll, non-crits only",
                ...row(stdDamageMultiplierStats(ship, parsedData, 0.0, false), formatMultiplier),
              ],
            },
            {
              cells: [
                "Std damage multiplier: (actual std damage / weapon base damage), assuming AVERAGE base roll, non-crits only",
                ...row(stdDamageMultiplierStats(ship, parsedData, 0.5, false), formatMultiplier),
              ],
            },
            {
              cells: [
                "Std damage multiplier: (actual std damage / weapon base damage), assuming MAX base roll, non-crits only",
                ...row(stdDamageMultiplierStats(ship, parsedData, 1.0, false), formatMultiplier),
              ],
            },
            {
              cells: [
                "Crit std damage multiplier: (actual std damage / weapon base damage), assuming MIN base roll, crits only",
                ...row(stdDamageMultiplierStats(ship, parsedData, 0.0, true), formatMultiplier),
              ],
            },
            {
              cells: [
                "Crit std damage multiplier: (actual std damage / weapon base damage), assuming AVERAGE base roll, crits only",
                ...row(stdDamageMultiplierStats(ship, parsedData, 0.5, true), formatMultiplier),
              ],
            },
            {
              cells: [
                "Crit std damage multiplier: (actual std damage / weapon base damage), assuming MAX base roll, crits only",
                ...row(stdDamageMultiplierStats(ship, parsedData, 1.0, true), formatMultiplier),
              ],
            },
          ]}
        ></CombatLogTable>
      </Grid>
      <Grid size={{ xs: 12 }}>
        <h2>Isolitic damage</h2>
        <CombatLogTable
          raw_json={raw_json}
          columns={[
            { label: "Stat", align: "left" },
            { label: "Samples", align: "left" },
            { label: "Min", align: "left" },
            { label: "Average", align: "left" },
            { label: "Max", align: "left" },
          ]}
          data={[
            {
              cells: [
                "Observed ISO/std damage ratio: (logged iso damage / logged standard damage)",
                ...row(isoDamageMultiplierStats(ship, parsedData), formatMultiplier),
              ],
            },
          ]}
        ></CombatLogTable>
        <p>
          This is an observed battle-log ratio, not a complete STFC isolytic buff multiplier. It
          compares logged isolytic damage against logged standard damage after all visible battle
          effects have already shaped the attack stream. Here are different bonus/cascade mixes that
          could produce the observed average ratio of {formatMultiplier(avgIsoMultiplier)}:
        </p>
        <CombatLogTable
          raw_json={raw_json}
          columns={[
            { label: "Observed ISO/std ratio", align: "left" },
            { label: "Iso damage bonus", align: "left" },
            { label: "Iso cascade bonus", align: "left" },
          ]}
          data={[0.0, 0.1, 0.2, 0.3, 0.4, 0.5, 0.6, 0.7, 0.8, 0.9, 1.0].map((x) => {
            return {
              cells: [
                formatMultiplier(avgIsoMultiplier),
                formatPercentage(x * avgIsoMultiplier),
                formatPercentage((avgIsoMultiplier * (1 - x)) / (1 + x * avgIsoMultiplier)),
              ],
            };
          })}
        ></CombatLogTable>
      </Grid>
      <Grid size={{ xs: 12 }}>
        <h2>Mitigation</h2>
        <CombatLogTable
          raw_json={raw_json}
          columns={[
            { label: "Stat", align: "left" },
            { label: "Samples", align: "left" },
            { label: "Min", align: "left" },
            { label: "Average", align: "left" },
            { label: "Max", align: "left" },
          ]}
          data={[
            ...(["polaron", "infusion"] as const).map((channel) => {
              const values = getStats(shipStats.damageIn, (sample) => sample[`${channel}_damage`] >= 1, (sample) => sample[`${channel}_mitigated`] / sample[`${channel}_damage`]);
              return {
                cells: [
                  `${channel === "polaron" ? "Polaron" : "Infusion"} mitigation`,
                  ...row(values, formatPercentage),
                ],
              };
            }),
            {
              cells: [
                "Std mitigation: (std mitigated damage / std damage)",
                ...row(stdMitigationStats(ship, parsedData), formatPercentage),
              ],
            },
            {
              cells: [
                "Iso mitigation: (iso mitigated damage / iso damage)",
                ...row(isoMitigationStats(ship, parsedData), formatPercentage),
              ],
            },
            {
              cells: [
                "Iso defense: (1 / (iso mitigation) - 1)",
                ...rowWithTf(
                  isoMitigationStats(ship, parsedData),
                  (x) => 1 / (1 - x) - 1,
                  formatPercentage,
                ),
              ],
            },
            {
              cells: [
                "Apex mitigation: (apex mitigated damage / unmitigated damage)",
                ...row(apexMitigationStats(ship, parsedData), formatPercentage),
              ],
            },
          ]}
        ></CombatLogTable>
        <p>
          The final apex mitigation depends on the apex barrier bonus of the defender and the apex
          shred bonus of the attacker. Here are different combinations of the two stats that lead to
          the observed average apex mitigation of {formatPercentage(avgApexMitigation)}:
        </p>
        <CombatLogTable
          raw_json={raw_json}
          columns={[
            { label: "Apex mitigation", align: "left" },
            { label: "Apex barrier bonus", align: "left" },
            { label: "Apex shred bonus", align: "left" },
          ]}
          data={[0.0, 0.1, 0.2, 0.3, 0.4, 0.5, 0.75, 1.0, 1.5, 1.55, 2.0, 5.0, 10.0].map((x) => {
            return {
              cells: [
                formatPercentage(avgApexMitigation),
                formatMultiplier((10000 / (1 - avgApexMitigation) - 10000) * (1 + x)),
                formatPercentage(x),
              ],
            };
          })}
        ></CombatLogTable>
      </Grid>
    </>
  );
};

export const Stats = ({ parsedData, input, data, raw_json }: StatsProps) => {
  const [shipId, setShipId] = useState<number | undefined>(parsedData.allShips[0]?.shipId);

  return (
    <React.Fragment>
      <Grid container spacing={2}>
        <Grid size={{ xs: 12 }}>
          <TextField
            id="select"
            label="Ship"
            placeholder="Select a ship"
            fullWidth
            value={shipId}
            select
            onChange={(event) => setShipId(+event.target.value)}
          >
            {Object.keys(parsedData.stats.ships).map((shipId) => (
              <MenuItem value={shipId} key={shipId}>
                {parsedData.shipById[+shipId].displayName}
              </MenuItem>
            ))}
          </TextField>
        </Grid>
        {shipId === undefined ? null : (
          <Content ship={parsedData.shipById[shipId]} parsedData={parsedData} raw_json={raw_json} />
        )}
      </Grid>
    </React.Fragment>
  );
};
