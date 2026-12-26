import { crewEvidence, metricPrompt, explainComparison, sharedUploads } from "./crewEvidence";
import { SCORE_CACHE } from "./scoredCache";
import {parsedCrewSql} from "./parsedCrew";
import { findCrews } from "./crewFinder";
import { crewOutcomeColumns } from "./crewOutcomeSql";
import { installCrewTransfer } from "./crewTransfer";
import { createHash, randomBytes } from "node:crypto";
import express, { NextFunction, Request, Response } from "express";
import cors from "cors";
import { existsSync, statSync } from "node:fs";
import { loadGameData } from "./loadGameData";
import { DB_PATH, db } from "./db";
import { saveFrontendParse } from "./parseAndStore";
import { maintenance } from "./maintenance";
import { IngestionWrites } from "./ingestionWrites";
import { authorizedEventIds } from "./eventAccess";
import { readQueries, ReadQueryUnavailable, ReadQueryWarming } from "./readQueries";
import { envList } from "./env";
import { parseWithFrontendParser } from "./frontendParser";
import { normalizeNewsPayload, publishNewsToDiscord, saveNewsItems, syncOfficialNews } from "./news";
import { isAllianceEventScoresPayload, normalizeAllianceEventScoresPayload, saveAllianceEventScoreSnapshots } from "./allianceEventScores";
import { isQuickScanPayload, normalizeQuickScanPayload, saveQuickScans } from "./quickScan";
import { isTerritorySlotsPayload, normalizeTerritorySlotsPayload, saveTerritorySlots } from "./territorySlots";
import { ingestTcZeroNodeObservation, isTcZeroNodeObservation, recentTcZeroNodeAlerts } from "./tcZeroNodeAlerts";
import { getGameChatBridgeStatus, getGameChatSocketCount, sendGameChatMessage, sendModBridgeFrame } from "./gameChatBridge";
import { parseBattleCsv } from "./csvBattle";
import { normalizeBattlePayload, summarizeSubmitResults } from "./battlePayload";
import { installSyncTransport } from "./syncTransport";

const gameData = loadGameData();
const ingestionWrites = new IngestionWrites(db);
const rejectedOrigins = new Set<string>();
const selfRegisterAttempts = new Map<string, { count: number; resetAt: number }>();
const feedbackAttempts = new Map<string, { count: number; resetAt: number }>();
let derivedRefreshTimer: ReturnType<typeof setTimeout> | undefined;
const pendingDerivedEventIds = new Set<number>();
let parseCatchupTimer: ReturnType<typeof setTimeout> | undefined;
let parseCatchupRunning = false;
const pendingParseEventIds = new Set<number>();
const recentGameChatMessages = new Map<string, number>();

function analyticsRoute(handler: (req:Request,res:Response)=>Promise<any>) {
    return (req:Request,res:Response,next:NextFunction) => {
        void handler(req,res).catch(error=>{
            if (res.headersSent) return next(error);
            if (error instanceof ReadQueryWarming) {
                void maintenance.scoreCache(error.ids).catch(()=>console.warn('Analysis cache refresh interrupted; retained completed batches'));
                res.setHeader('Retry-After','3');
                res.status(202).json({count:0,results:[],analysis_status:'updating',pending_events:error.ids.length,total_events:error.total});
            } else if (error instanceof ReadQueryUnavailable) {
                res.setHeader("Retry-After","15");
                res.status(503).json({error:"Observed battle data is taking too long. Please retry shortly."});
            } else next(error);
        });
    };
}
const readAnalytics = (sql:string,params:unknown[]=[],batches?:unknown[][],scope?:{sql:string;params:unknown[]}) =>
    readQueries.query({path:DB_PATH,sql,params,batches,scope,scoredCache:!!scope});

function queueDerivedRefresh(eventIds: number | number[], delayMs = 1500) {
    if (String(process.env.STFC_AUTO_REFRESH_DERIVED ?? "true").toLowerCase() === "false") return;

    for (const eventId of Array.isArray(eventIds) ? eventIds : [eventIds]) {
        const id = Number(eventId);
        if (Number.isFinite(id)) pendingDerivedEventIds.add(id);
    }
    if (derivedRefreshTimer) clearTimeout(derivedRefreshTimer);
    derivedRefreshTimer = setTimeout(async () => {
        derivedRefreshTimer = undefined;
        try {
            const ids = [...pendingDerivedEventIds];
            pendingDerivedEventIds.clear();
            await maintenance.derived(ids);
        } catch (error) {
            console.warn("Deferred derived table refresh failed:", error);
        }
    }, delayMs);
}

function queueParseCatchup(delayMs = 1000, eventIds:number[] = []) {
    if (!envFlag("STFC_ENABLE_BACKGROUND_PARSE", true)) return;
    for (const id of eventIds) if (Number.isSafeInteger(id) && id > 0) pendingParseEventIds.add(id);
    if (parseCatchupTimer) return;
    parseCatchupTimer = setTimeout(async () => {
        parseCatchupTimer = undefined;
        if (parseCatchupRunning) {
            queueParseCatchup(5000);
            return;
        }

        parseCatchupRunning = true;
        try {
            const ids = [...pendingParseEventIds];
            pendingParseEventIds.clear();
            if (ids.length) await maintenance.parseEvents(ids);
            else await maintenance.parse(Number(process.env.STFC_BACKGROUND_PARSE_BATCH_SIZE ?? 1));
        } catch (error) {
            console.warn("Deferred battle parse failed:", error);
        } finally {
            parseCatchupRunning = false;
        }
    }, delayMs);
}

export type ApiClient = {
    id: number;
    display_name: string | null;
    player_id: string | null;
    alliance_id: string | null;
    can_read_mcp?: number;
    can_write_mcp?: number;
    battlelogs_shared?: number;
};

function canUseOfficerPresetMod(client?: ApiClient) {
    if (!client) return false;

    const allowedClientIds = envList("STFC_MOD_PRESET_ALLOWED_API_CLIENT_IDS")
        .map((value) => Number(value))
        .filter((value) => Number.isFinite(value));
    if (allowedClientIds.includes(client.id)) return true;

    const allowedPlayerIds = envList("STFC_MOD_PRESET_ALLOWED_PLAYER_IDS");
    if (client.player_id && allowedPlayerIds.includes(client.player_id)) return true;

    const allowedDisplayNames = envList("STFC_MOD_PRESET_ALLOWED_DISPLAY_NAMES", [])
        .map((value) => value.toLowerCase());
    if (client.display_name && allowedDisplayNames.includes(client.display_name.toLowerCase())) return true;

    return false;
}

const AI_REQUEST_LIMIT_BYTES = Number(process.env.STFC_AI_REQUEST_LIMIT_BYTES ?? 64_000);
const AI_MAX_ANSWER_CHARS = Number(process.env.STFC_AI_MAX_ANSWER_CHARS ?? 3200);
const LOCAL_AI_CONTEXT_CHARS = Number(process.env.STFC_LOCAL_AI_CONTEXT_CHARS ?? 1800);
const LOCAL_AI_TIMEOUT_MS = Number(process.env.STFC_LOCAL_AI_TIMEOUT_MS ?? 35_000);
const SWATBOT_HOURLY_LIMIT = 20;

function envFlag(name: string, fallback = false) {
    const value = process.env[name];
    if (value === undefined) return fallback;
    return ["1", "true", "yes", "on"].includes(value.trim().toLowerCase());
}

function compactMetric(value: unknown, digits = 1) {
    const n = Number(value);
    if (!Number.isFinite(n)) return "n/a";
    const abs = Math.abs(n);
    if (abs >= 1_000_000_000_000) return `${(n / 1_000_000_000_000).toFixed(digits)}T`;
    if (abs >= 1_000_000_000) return `${(n / 1_000_000_000).toFixed(digits)}B`;
    if (abs >= 1_000_000) return `${(n / 1_000_000).toFixed(digits)}M`;
    if (abs >= 1_000) return `${(n / 1_000).toFixed(digits)}K`;
    return n.toFixed(abs < 10 ? digits : 0);
}

function signedPercent(value: unknown, lowerIsBetter = false) {
    const n = Number(value);
    if (!Number.isFinite(n)) return "n/a";
    const label = `${n > 0 ? "+" : ""}${n.toFixed(1)}%`;
    if (Math.abs(n) < 0.1) return "flat";
    if (lowerIsBetter) return n < 0 ? `${label} better` : `${label} worse`;
    return n > 0 ? `${label} better` : `${label} worse`;
}

function crewTitle(label: unknown) {
    const text = String(label ?? "Unknown crew").trim();
    const parts = text.split("/").map((part) => part.trim()).filter(Boolean);
    return parts.length >= 2 ? parts[1] : text.split("|")[0]?.trim() || text || "Unknown crew";
}

function localAiAssistFallback(payload: any, reason: string) {
    const context = payload?.context ?? {};
    const supported = Array.isArray(context.supported_findings) ? context.supported_findings : [];
    const unsafe = Array.isArray(context.unsafe_findings) ? context.unsafe_findings : [];
    const baselines = Array.isArray(context.baseline_runs) ? context.baseline_runs : [];
    const best = supported[0] ?? baselines[0] ?? null;

    if (!best && !unsafe.length) return null;

    const lines: string[] = [];
    lines.push("I could not reach the SwatBot AI bridge, so this is a local evidence-only answer from the loaded Run Insights rows.");
    lines.push("");

    if (best) {
        const target = `${best.ship ?? "Ship"} vs ${best.target ?? "target"}`;
        const metrics = best.metrics ?? {};
        const deltas = best.deltas_pct ?? null;
        const previous = best.previous_crew ? crewTitle(best.previous_crew) : null;
        lines.push(`Best supported loaded setup: ${crewTitle(best.crew)} on ${target}.`);
        if (previous && deltas) {
            lines.push(`Compared with ${previous}: hull per kill ${signedPercent(deltas.net_hull_damage_after_repairs, true)}, rounds ${signedPercent(deltas.rounds, true)}, score ${signedPercent(deltas.combat_efficiency_score, false)}.`);
        }
        lines.push(`Evidence: ${metrics.battles ?? "n/a"} battles, survival ${compactMetric((Number(metrics.survival_rate) || 0) * 100)}%, losses ${metrics.losses ?? 0}, deaths ${metrics.deaths ?? 0}, net hull ${compactMetric(metrics.net_hull_damage_after_repairs)}.`);
        lines.push("Grinding call: prefer this only if survival is clean and net hull per successful kill is lower. Rounds are a tie-breaker, not the main reason.");
        lines.push("Next test: keep ship, target, tier, and bridge the same, then change one below-deck officer for 5-10 matching battles.");
    }

    if (unsafe.length) {
        const unsafeList = unsafe.slice(0, 3).map((run: any) => `${crewTitle(run.crew)} on ${run.ship ?? "ship"} vs ${run.target ?? "target"}`).join("; ");
        lines.push("");
        lines.push(`Do not treat these as grinding recommendations yet: ${unsafeList}. They include a loss, death, or survival warning.`);
    }

    lines.push("");
    lines.push(`Bridge status: ${reason}.`);
    return {
        source: "local-evidence-fallback",
        answer: lines.join("\n"),
        degraded: true,
    };
}

function pctDisplay(value: unknown, digits = 1) {
    const n = Number(value);
    if (!Number.isFinite(n)) return "n/a";
    const pct = Math.abs(n) <= 1 ? n * 100 : n;
    return `${pct > 0 ? "+" : ""}${pct.toFixed(digits)}%`;
}

function plainPct(value: unknown, digits = 1) {
    const n = Number(value);
    if (!Number.isFinite(n)) return "n/a";
    const pct = Math.abs(n) <= 1 ? n * 100 : n;
    return `${pct.toFixed(digits)}%`;
}

function setupCrewText(run: any, field = "current_crew") {
    const crew = run?.[field] ?? {};
    const captain = crew.captain ?? crewTitle(run?.crew ?? run?.crew_label ?? run?.finding);
    const bridge = crew.bridge ?? captain;
    const below = crew.belowDeck ?? crew.below_deck ?? "";
    return [
        `Captain: ${captain}`,
        `Bridge: ${bridge}`,
        below ? `Below deck: ${below}` : "",
    ].filter(Boolean).join("\n");
}

function runHasUnsafeSignal(run: any) {
    const metrics = run?.metrics ?? {};
    return Number(metrics.losses ?? 0) > 0 ||
        Number(metrics.deaths ?? 0) > 0 ||
        (Number.isFinite(Number(metrics.survival_rate)) && Number(metrics.survival_rate) < 1) ||
        /failed|lost|death|unsafe/i.test(String(run?.finding ?? ""));
}

function runSampleText(run: any) {
    const sample = run?.sample ?? {};
    const current = sample.current_battles ?? run?.metrics?.battles ?? "n/a";
    const previous = sample.previous_battles;
    return previous ? `${current} vs ${previous} battles` : `${current} battles`;
}

function runMetricLine(run: any) {
    const metrics = run?.metrics ?? {};
    return [
        `survival ${plainPct(metrics.survival_rate)}`,
        `net hull ${compactMetric(metrics.avg_net_hull_damage_after_repairs ?? metrics.net_hull_damage_after_repairs)}`,
        `trade ${compactMetric(metrics.avg_damage_exchange_ratio)}`,
        `rounds ${Number.isFinite(Number(metrics.avg_rounds)) ? Number(metrics.avg_rounds).toFixed(2) : "n/a"}`,
        `mitigation ${plainPct(metrics.avg_mitigation_pct)}`,
        `crit ${plainPct(metrics.avg_crit_rate)}`,
    ].join(", ");
}

function runDeltaLine(run: any) {
    const deltas = run?.deltas_pct;
    if (!deltas) return "";
    return [
        `hull ${pctDisplay(deltas.net_hull_damage_after_repairs)} (${Number(deltas.net_hull_damage_after_repairs) < 0 ? "better" : "worse"})`,
        `rounds ${pctDisplay(deltas.rounds)}`,
        `score ${pctDisplay(deltas.combat_efficiency_score)}`,
        Number.isFinite(Number(deltas.damage_exchange_ratio)) ? `trade ${pctDisplay(deltas.damage_exchange_ratio)}` : "",
    ].filter(Boolean).join(", ");
}

function runConfidenceText(run: any) {
    const confidence = run?.sample?.comparison_confidence ?? run?.sample?.run_reliability ?? {};
    return confidence.level ?? confidence.label ?? "unknown";
}

function buildRunInsightsRuleAnswer(payload: any, reason?: string) {
    const context = payload?.context ?? {};
    const supported = Array.isArray(context.supported_findings) ? context.supported_findings : [];
    const unsafe = Array.isArray(context.unsafe_findings) ? context.unsafe_findings : [];
    const baselines = Array.isArray(context.baseline_runs) ? context.baseline_runs : [];
    const question = String(payload?.question ?? "");
    const intent = stfcAssistQuestionIntent(question);
    const best = supported.find((run: any) => !runHasUnsafeSignal(run)) ?? baselines.find((run: any) => !runHasUnsafeSignal(run)) ?? null;

    if (!best && !unsafe.length && !baselines.length) return null;

    if (intent === "evidence") {
        return [
            "Evidence loaded for this Run Insights view:",
            `Supported findings: ${supported.length}. Unsafe/failed findings: ${unsafe.length}. Baselines: ${baselines.length}.`,
            `Total runs loaded: ${context.summary?.total_runs_loaded ?? "n/a"}. Matched comparisons: ${context.summary?.matched_comparisons ?? "n/a"}.`,
            "Confidence is strongest when the same ship, target level, bridge, below deck, FT/CT, exos, and battle type are held steady across several battles.",
            "For grinding, one fast kill is not enough. I need repeated survival and low net hull per successful kill.",
            reason ? `Reason: ${reason}` : "",
        ].filter(Boolean).join("\n");
    }

    if (intent === "compare") {
        const rows = [...supported, ...baselines].filter((run: any) => !runHasUnsafeSignal(run)).slice(0, 3);
        if (!rows.length) return null;
        return [
            "Best comparison from the loaded evidence:",
            ...rows.map((run: any, index: number) => [
                `${index + 1}. ${run.finding ?? crewTitle(run.crew)} on ${run.target ?? "the loaded target"} (${runSampleText(run)}, ${runConfidenceText(run)} confidence).`,
                `   Metrics: ${runMetricLine(run)}.`,
                runDeltaLine(run) ? `   Change vs previous: ${runDeltaLine(run)}.` : "",
            ].filter(Boolean).join("\n")),
            "Read this as a controlled comparison only if FT/CT, exos, target level, and ship tier stayed the same. If those changed, it is an observed trend, not proof.",
        ].join("\n");
    }

    if (best) {
        const previousCrew = best.previous_crew ? setupCrewText(best, "previous_crew") : "";
        const lines = [
            `${best.finding ?? "Best supported loaded setup"} on ${best.target ?? "the loaded target"}.`,
            `Confidence: ${runConfidenceText(best)} from ${runSampleText(best)}.`,
            `Why it looks better: ${runMetricLine(best)}.`,
            runDeltaLine(best) ? `Change vs previous: ${runDeltaLine(best)}.` : "",
            "",
            "Current setup:",
            setupCrewText(best, "current_crew"),
        ];
        if (previousCrew) {
            lines.push("", "Previous setup:", previousCrew);
        }
        if (unsafe.length) {
            lines.push("", `Do not use these as proof yet: ${unsafe.slice(0, 2).map((run: any) => run.finding ?? crewTitle(run.crew)).join("; ")}. They include loss/death/survival warnings.`);
        }
        lines.push(
            "",
            "Player read: for grinding, I would trust survival and low hull cost more than fewer rounds. Faster is only better after the setup survives cleanly.",
            "Next test: repeat the current setup for 5-10 same-target battles, then change one thing only: bridge slot, below deck slot, FT/CT, exo, ship tier, or target level.",
        );
        if (reason) lines.push("", `Reason: ${reason}`);
        return lines.filter(Boolean).join("\n");
    }

    return null;
}

function buildShipComparisonRuleAnswer(payload: any, reason?: string) {
    const context = payload?.context ?? {};
    const build = context.selected_build ?? {};
    const target = context.target ?? {};
    const observed = Array.isArray(context.observed_comparable_results) ? context.observed_comparable_results : [];
    const matched = build.matched_observed_result;
    const rows = observed.slice(0, 4);
    const question = String(payload?.question ?? "");
    const intent = stfcAssistQuestionIntent(question);

    if (!build && !rows.length) return null;

    const lines: string[] = [];
    lines.push(`${build.ship ?? build.build ?? "Selected build"} vs ${target?.name ?? "selected target"}: ${build.confidence ?? "unknown"} confidence.`);
    lines.push(`Predicted score: ${build.score ?? "n/a"}. Reason: ${build.confidence_reason ?? "not enough matching evidence captured"}.`);
    if (Array.isArray(build.signals) && build.signals.length) lines.push(`Signals: ${build.signals.slice(0, 4).join("; ")}.`);
    if (Array.isArray(build.warnings) && build.warnings.length) lines.push(`Warnings: ${build.warnings.slice(0, 3).join("; ")}.`);

    if (matched) {
        lines.push("");
        lines.push(`Closest observed result: ${matched.ship ?? "ship"} vs ${matched.target_family ?? "target"}, ${matched.battles ?? "n/a"} battles, captain ${matched.captain ?? "unknown"}, rounds ${matched.avg_rounds ?? "n/a"}, score ${matched.score ?? "n/a"}.`);
    }

    if (rows.length) {
        lines.push("");
        lines.push(intent === "compare" ? "Comparable observed rows:" : "Observed evidence I would trust first:");
        for (const row of rows) {
            lines.push(`- ${row.ship ?? "ship"} vs ${row.target_family ?? "target"}: ${row.battles ?? "n/a"} battles, ${row.captain ?? "unknown captain"} / ${row.bridge ?? "unknown bridge"}, trade ${compactMetric(row.avg_trade)}, rounds ${Number.isFinite(Number(row.avg_rounds)) ? Number(row.avg_rounds).toFixed(2) : "n/a"}, score ${compactMetric(row.score)}.`);
        }
    } else {
        lines.push("");
        lines.push("No comparable observed battle rows were supplied, so this is a planning estimate, not proof.");
    }

    lines.push("");
    lines.push("Average-player answer: use this as a test plan unless the observed rows match the same player, ship, target level, FT/CT, and exos. For farming, prove it by logging repeated kills with low net hull loss.");
    if (reason) lines.push(`Reason: ${reason}`);
    return lines.join("\n");
}

function buildDeterministicAiAnswer(payload: any, reason?: string) {
    const feature = String(payload?.feature ?? "");
    if (feature === "battle-log-detail") return buildBattleLogFactAnswer(payload, reason);
    if (feature === "stfc-ai-assist-public") return buildObservedIntentAnswer(payload, reason);
    if (feature === "run-insights") return buildRunInsightsRuleAnswer(payload, reason);
    if (feature === "ship-comparison") return buildShipComparisonRuleAnswer(payload, reason);
    return null;
}

function extractAiText(body: any): string {
    if (typeof body === "string") return body;
    if (!body || typeof body !== "object") return "";
    const direct =
        body.answer ??
        body.response ??
        body.text ??
        body.content ??
        body.message ??
        body.output;
    if (typeof direct === "string") return direct;
    const choice = Array.isArray(body.choices) ? body.choices[0] : null;
    const choiceText =
        choice?.message?.content ??
        choice?.text ??
        choice?.content;
    return typeof choiceText === "string" ? choiceText : "";
}

function truncateText(text: string, maxChars: number) {
    if (text.length <= maxChars) return text;
    return `${text.slice(0, Math.max(0, maxChars - 120)).trimEnd()}\n\n[Answer shortened because it reached the configured local AI response limit.]`;
}

function middleTruncateText(text: string, maxChars: number) {
    if (text.length <= maxChars) return text;
    const marker = "\n... [trimmed for local NPU context window] ...\n";
    const side = Math.max(200, Math.floor((maxChars - marker.length) / 2));
    return `${text.slice(0, side).trimEnd()}${marker}${text.slice(-side).trimStart()}`;
}

function compactJsonForLocalAi(value: any, depth = 0): any {
    if (value === null || value === undefined) return value;
    if (typeof value === "string") return middleTruncateText(value, depth <= 1 ? 700 : 220);
    if (typeof value !== "object") return value;
    if (Array.isArray(value)) {
        return value.slice(0, depth <= 1 ? 4 : 3).map((item) => compactJsonForLocalAi(item, depth + 1));
    }
    const out: Record<string, any> = {};
    for (const [key, item] of Object.entries(value)) {
        out[key] = compactJsonForLocalAi(item, depth + 1);
    }
    return out;
}

function localAiCandidates(context: any) {
    const comparison = context?.comparison ?? {};
    const exact =
        comparison.candidates ??
        context?.exact_candidates ??
        context?.observed_battle_summary ??
        context?.observed_rows ??
        [];
    const nearby =
        comparison.nearby_candidates ??
        context?.nearby_candidates ??
        context?.nearby_battle_summary ??
        context?.nearby_rows ??
        [];
    return {
        exact: Array.isArray(exact) ? exact : [],
        nearby: Array.isArray(nearby) ? nearby : [],
    };
}

function metricValue(candidate: any, key: string) {
    const raw = candidate?.metrics?.[key];
    if (raw && typeof raw === "object" && "value" in raw) return Number(raw.value);
    return Number(raw);
}

function metricDisplay(candidate: any, key: string, fallbackDigits = 1) {
    const raw = candidate?.metrics?.[key];
    if (raw && typeof raw === "object" && raw.display !== undefined && raw.display !== null) {
        return String(raw.display);
    }
    const value = metricValue(candidate, key);
    return Number.isFinite(value) ? compactMetric(value, fallbackDigits) : "n/a";
}

function crewLine(candidate: any) {
    const setup = candidate?.setup ?? {};
    const captain = setup.captain ?? "Unknown captain";
    const bridge = setup.bridge ?? captain;
    return `${captain} (${bridge})`;
}

function belowDeckLine(candidate: any) {
    const belowDeck = candidate?.setup?.below_deck;
    return belowDeck ? String(belowDeck) : "not captured";
}

function observedBattleCount(candidate: any) {
    const battles = Number(candidate?.sample?.battles ?? 0);
    return Number.isFinite(battles) ? battles : 0;
}

function observedMetric(candidate: any, key: string) {
    const value = metricValue(candidate, key);
    return Number.isFinite(value) ? value : null;
}

function observedPctMetric(candidate: any, key: string) {
    const value = observedMetric(candidate, key);
    if (value === null) return null;
    return Math.abs(value) <= 1 ? value * 100 : value;
}

function observedSetupLabel(candidate: any) {
    return `${crewLine(candidate)}; below deck ${belowDeckLine(candidate)}`;
}

function observedGrindingScore(candidate: any) {
    const battles = observedBattleCount(candidate);
    const combatScore = observedMetric(candidate, "encounter_score");
    const netHull = observedMetric(candidate, "net_hull_damage");
    const rounds = observedMetric(candidate, "avg_rounds");
    const trade = observedMetric(candidate, "damage_trade_ratio");
    const mitigation = observedPctMetric(candidate, "mitigation");
    const crit = observedPctMetric(candidate, "critical_hit_rate");

    // This is intentionally a grinding score, not a burst-damage score.
    // Repeated evidence, low hull cost, and exchange ratio matter before speed.
    return (
        Math.min(battles, 20) * 10 +
        (Number.isFinite(trade) ? Math.min(Math.max(trade ?? 0, 0), 1000) * 0.18 : 0) +
        (Number.isFinite(mitigation) ? Math.min(Math.max(mitigation ?? 0, 0), 100) * 1.5 : 0) +
        (Number.isFinite(crit) ? Math.min(Math.max(crit ?? 0, 0), 100) * 0.25 : 0) +
        (Number.isFinite(combatScore) ? Math.log10(Math.max(1, Math.abs(combatScore ?? 0))) * 8 : 0) -
        (Number.isFinite(netHull) ? Math.log10(Math.max(1, netHull ?? 0)) * 7 : 0) -
        (Number.isFinite(rounds) ? Math.min(Math.max(rounds ?? 0, 0), 50) * 2 : 0)
    );
}

function observedConfidence(candidate: any, exactEvidence: boolean) {
    const battles = observedBattleCount(candidate);
    if (!exactEvidence) return "low";
    if (battles >= 15) return "high";
    if (battles >= 5) return "medium";
    return "low";
}

function observedReasonLine(candidate: any) {
    const reasons: string[] = [];
    const battles = observedBattleCount(candidate);
    const netHull = metricDisplay(candidate, "net_hull_damage");
    const trade = metricDisplay(candidate, "damage_trade_ratio");
    const mitigation = metricDisplay(candidate, "mitigation");
    const rounds = metricDisplay(candidate, "avg_rounds", 2);
    const score = metricDisplay(candidate, "encounter_score");

    if (battles > 0) reasons.push(`${battles} observed battle${battles === 1 ? "" : "s"}`);
    if (netHull !== "n/a") reasons.push(`${netHull} net hull per kill`);
    if (trade !== "n/a") reasons.push(`${trade} damage trade`);
    if (mitigation !== "n/a") reasons.push(`${mitigation} mitigation`);
    if (rounds !== "n/a") reasons.push(`${rounds} rounds`);
    if (score !== "n/a") reasons.push(`${score} combat score`);
    return reasons.join(", ");
}

function observedTradeoffLine(top: any, runner: any) {
    if (!top || !runner) return "";
    const topHull = observedMetric(top, "net_hull_damage");
    const runnerHull = observedMetric(runner, "net_hull_damage");
    const topRounds = observedMetric(top, "avg_rounds");
    const runnerRounds = observedMetric(runner, "avg_rounds");
    const topTrade = observedMetric(top, "damage_trade_ratio");
    const runnerTrade = observedMetric(runner, "damage_trade_ratio");
    const notes: string[] = [];

    if (topHull !== null && runnerHull !== null) {
        if (topHull < runnerHull) notes.push(`lower hull cost than the next setup (${compactMetric(topHull)} vs ${compactMetric(runnerHull)})`);
        if (topHull > runnerHull) notes.push(`higher hull cost than the next setup (${compactMetric(topHull)} vs ${compactMetric(runnerHull)}), so this is not a clean farming win`);
    }
    if (topTrade !== null && runnerTrade !== null) {
        if (topTrade > runnerTrade) notes.push(`better damage trade (${compactMetric(topTrade)} vs ${compactMetric(runnerTrade)})`);
        if (topTrade < runnerTrade) notes.push(`weaker damage trade (${compactMetric(topTrade)} vs ${compactMetric(runnerTrade)})`);
    }
    if (topRounds !== null && runnerRounds !== null) {
        if (topRounds < runnerRounds) notes.push(`faster kills (${topRounds.toFixed(2)} vs ${runnerRounds.toFixed(2)} rounds)`);
        if (topRounds > runnerRounds) notes.push(`slower kills (${topRounds.toFixed(2)} vs ${runnerRounds.toFixed(2)} rounds)`);
    }

    return notes.length ? `Tradeoff versus runner-up: ${notes.join("; ")}.` : "";
}

function buildObservedCrewRuleAnswer(payload: any, reason?: string) {
    const context = payload?.context ?? {};
    const selectedShip = context?.selected_setup?.player_ship;
    const selectedTarget = context?.selected_setup?.hostile_or_target;
    const candidates = localAiCandidates(context);
    const exact = candidates.exact;
    const nearby = candidates.nearby;
    const rows = exact.length ? exact : nearby;
    const evidenceStatus = context?.evidence_status ?? (exact.length ? "exact matches" : nearby.length ? "nearby evidence" : "no observed rows");

    if (!rows.length) {
        return [
            "I do not have matching observed battle rows for that selected ship and hostile yet.",
            `Selected ship: ${selectedShip?.name ?? "not selected"}.`,
            `Selected hostile/target: ${selectedTarget?.name ?? "not selected"}${selectedTarget?.level ? ` L${selectedTarget.level}` : ""}.`,
            "I should treat any answer as low confidence until battle logs exist for that ship/target pairing.",
            "Next useful test: run 5-10 battles with one crew, then change only one real STFC variable: captain/bridge, below deck, forbidden tech, chaos tech, active exo/timed boost, or target level.",
            reason ? `Reason: ${reason}` : "",
        ].filter(Boolean).join("\n");
    }

    const scored = rows
        .map((candidate: any) => {
            const battles = observedBattleCount(candidate);
            const sortScore = observedGrindingScore(candidate);
            return { candidate, battles, sortScore };
        })
        .sort((a: any, b: any) => b.sortScore - a.sortScore);
    const top = scored[0]?.candidate;
    const runner = scored[1]?.candidate;
    const targetName =
        top?.setup?.target ??
        selectedTarget?.name ??
        "selected target";
    const shipName =
        top?.setup?.ship ??
        selectedShip?.name ??
        "selected ship";
    const confidence = observedConfidence(top, exact.length > 0);
    const tradeoff = observedTradeoffLine(top, runner);

    const lines = [
        `Best grinding read for ${shipName}${top?.setup?.ship_level ? ` L${top.setup.ship_level}` : ""} vs ${targetName}${top?.setup?.target_level ? ` L${top.setup.target_level}` : selectedTarget?.level ? ` L${selectedTarget.level}` : ""}: ${crewLine(top)}.`,
        `Below deck: ${belowDeckLine(top)}.`,
        `Why: ${observedReasonLine(top)}.`,
        `Confidence: ${confidence} from ${top?.sample?.battles ?? "n/a"} battle sample${Number(top?.sample?.battles ?? 0) === 1 ? "" : "s"} using ${evidenceStatus}.`,
    ];

    if (runner) {
        lines.push(`Runner-up: ${observedSetupLabel(runner)}.`);
        lines.push(`Runner-up read: ${observedReasonLine(runner)}.`);
        if (tradeoff) lines.push(tradeoff);
    }

    lines.push("Player read: for grinding, I am weighting repeatability, hull cost, and trade ratio ahead of round count. Fast kills are only better when they do not cost more hull or depend on a tiny sample.");
    lines.push("Next controlled test: keep ship, target level, FT/CT, exos, and battle type the same. Change one officer slot, then collect another 5-10 logs and compare net hull per kill plus survival first.");
    if (reason) lines.push(`Reason: ${reason}`);
    return lines.join("\n");
}

function stfcAssistQuestionIntent(question: unknown) {
    const text = String(question ?? "").toLowerCase();
    if (/\b(why|explain|how come)\b/.test(text)) return "explain";
    if (/\b(missing|need more data|what data|confidence|why.*low|low confidence|enough data)\b/.test(text)) return "evidence";
    if (/\b(compare|difference|versus| vs |runner|second|tradeoff|trade-off)\b/.test(text)) return "compare";
    if (/\b(crew|setup|build|use|best|recommend|test next|next test|what should i run|what should i use)\b/.test(text)) return "recommend";
    return "open";
}

function buildObservedEvidenceAnswer(payload: any) {
    const context = payload?.context ?? {};
    const selectedShip = context?.selected_setup?.player_ship;
    const selectedTarget = context?.selected_setup?.hostile_or_target;
    const candidates = localAiCandidates(context);
    const exact = candidates.exact.length;
    const nearby = candidates.nearby.length;
    const status = context?.evidence_status ?? "unknown";
    const rows = candidates.exact.length ? candidates.exact : candidates.nearby;
    const totalBattles = rows.reduce((sum: number, row: any) => sum + Number(row?.sample?.battles ?? 0), 0);
    const lines = [
        `Loaded evidence for ${selectedShip?.name ?? "the selected ship"} vs ${selectedTarget?.name ?? "the selected target"}${selectedTarget?.level ? ` L${selectedTarget.level}` : ""}.`,
        `Evidence status: ${status}. Exact candidates: ${exact}. Nearby candidates: ${nearby}. Candidate battle samples shown: ${totalBattles}.`,
        totalBattles <= 2
            ? "Confidence is low because the loaded candidates only cover one or two battle samples. Treat the result as a starting point, not proof."
            : "Confidence improves when the same setup repeats across multiple logs with clean survival and similar target conditions.",
    ];
    if (rows.length) {
        lines.push("");
        lines.push(buildObservedCrewRuleAnswer(payload, "Evidence count questions still need a practical read, not just row totals."));
    } else {
        lines.push("For a stronger answer, keep ship, target level, FT/CT, and exos fixed, then collect 5-10 battles per crew change.");
    }
    return lines.join("\n");
}

function buildObservedComparisonAnswer(payload: any) {
    const context = payload?.context ?? {};
    const candidates = localAiCandidates(context);
    const rows = (candidates.exact.length ? candidates.exact : candidates.nearby).slice(0, 3);
    if (rows.length < 2) return buildObservedCrewRuleAnswer(payload, "Only one observed candidate is loaded, so there is nothing solid to compare yet.");
    return [
        `Top comparison from loaded observed rows:`,
        ...rows.map((row: any, index: number) =>
            `${index + 1}. ${crewLine(row)}; below deck ${belowDeckLine(row)}; ${row?.sample?.battles ?? "n/a"} battles; score ${metricDisplay(row, "encounter_score")}; net hull ${metricDisplay(row, "net_hull_damage")}; rounds ${metricDisplay(row, "avg_rounds", 2)}; trade ${metricDisplay(row, "damage_trade_ratio")}.`
        ),
        "Read this as a comparison only if the rows share the same ship, target level, FT/CT, exos, and battle type. If those changed, it is an observed result, not a controlled test.",
    ].join("\n");
}

function buildObservedIntentAnswer(payload: any, reason?: string) {
    const intent = stfcAssistQuestionIntent(payload?.question);
    if (intent === "evidence") return buildObservedEvidenceAnswer(payload);
    if (intent === "compare") return buildObservedComparisonAnswer(payload);
    if (intent === "recommend" || intent === "open" || intent === "explain") return buildObservedCrewRuleAnswer(payload, reason);
    return buildObservedCrewRuleAnswer(payload, reason);
}

function buildLocalAiContext(payload: any) {
    const context = payload?.context ?? {};
    const feature = String(payload?.feature ?? "");

    if (feature === "battle-log-detail") {
        return {
            source: context.source ?? "combatlog-detail",
            battle_id: context.battle_id ?? null,
            instruction: context.instruction ?? null,
            compact_battle_context: middleTruncateText(String(context.compact_battle_context ?? ""), 2200),
        };
    }

    if (feature === "run-insights") {
        return {
            filters: compactJsonForLocalAi(context.filters),
            summary: compactJsonForLocalAi(context.summary),
            supported_findings: compactJsonForLocalAi(Array.isArray(context.supported_findings) ? context.supported_findings.slice(0, 3) : []),
            unsafe_findings: compactJsonForLocalAi(Array.isArray(context.unsafe_findings) ? context.unsafe_findings.slice(0, 2) : []),
            baseline_runs: compactJsonForLocalAi(Array.isArray(context.baseline_runs) ? context.baseline_runs.slice(0, 2) : []),
            instruction: context.instruction ?? null,
        };
    }

    if (feature === "ship-comparison") {
        return {
            encounter: context.encounter ?? null,
            selected_build: compactJsonForLocalAi(context.selected_build),
            target: compactJsonForLocalAi(context.target),
            observed_comparable_results: compactJsonForLocalAi(Array.isArray(context.observed_comparable_results) ? context.observed_comparable_results.slice(0, 3) : []),
            instruction: context.instruction ?? null,
        };
    }

    if (feature === "stfc-ai-assist-public") {
        const candidates = localAiCandidates(context);
        return {
            source: context.source ?? null,
            context_mode: context.context_mode ?? null,
            filters: compactJsonForLocalAi(context.filters),
            selected_setup: compactJsonForLocalAi(context.selected_setup),
            evidence_status: context.evidence_status ?? null,
            candidate_counts: {
                exact: candidates.exact.length,
                nearby: candidates.nearby.length,
            },
            exact_candidates: compactJsonForLocalAi(candidates.exact.slice(0, 4)),
            nearby_candidates: compactJsonForLocalAi(candidates.nearby.slice(0, 3)),
            key_rules: [
                "Answer from exact_candidates first.",
                "If exact_candidates is empty, say only nearby evidence exists.",
                "Do not say the ship or target is unspecified if selected_setup has names.",
                "For grinding, lower net_hull_damage and clean repeatability matter more than fewer rounds.",
            ],
        };
    }

    return compactJsonForLocalAi(context);
}

function sanitizeStfcAiAnswer(answer: string) {
    const bannedGenericAdvice =
        /(positioning|evasion|defensive maneuvers|maneuverability|sufficient armor|manual shield|shields to withstand|quick repairs|ship systems|patches or mods|patches\/mods|maintaining control|strategies?|standard-issue ship|focus on tactics|current setup is optimal|avoid damage|damage control|health system|hull design|hull maintenance|incoming fire|layers of protection|sufficient resources|tokens for shields|weapons and other critical items)/i;
    const lines = answer
        .split(/\r?\n/)
        .filter((line) => !bannedGenericAdvice.test(line));
    return lines.join("\n").replace(/\n{3,}/g, "\n\n").trim();
}

function buildEvidencePreamble(payload: any) {
    const context = payload?.context ?? {};
    const compactContext = String(context.compact_battle_context ?? "");
    const lowerCompact = compactContext.toLowerCase();
    const lines: string[] = [];

    if (payload?.feature === "battle-log-detail") {
        if (
            lowerCompact.includes("viewer/token result: lost") ||
            lowerCompact.includes("result: lost") ||
            lowerCompact.includes("outcome: lost") ||
            lowerCompact.includes("hull ended at zero") ||
            lowerCompact.includes("hull ended: zero")
        ) {
            lines.push("Evidence check: the loaded battle context says the user lost. Treat this as a failed run, not a kill.");
        }
        if (lowerCompact.includes("user was defender") || lowerCompact.includes("owner was defender")) {
            lines.push("Focal side: use the viewer/owner defender side as the user's result, not automatically the initiator.");
        }
    }

    if (Array.isArray(context.observed_battle_summary) && context.observed_battle_summary.length === 0) {
        lines.push("Evidence check: no matching observed crew summaries were loaded, so any recommendation must be low confidence.");
    }

    if (!lines.length) return "";
    return `Grounded local-sync facts:\n${lines.join("\n")}\n\n`;
}

function buildRuleBasedAiAnswer(payload: any, reason: string) {
    const context = payload?.context ?? {};
    const compactContext = String(context.compact_battle_context ?? "");
    const lowerCompact = compactContext.toLowerCase();

    if (payload?.feature === "battle-log-detail" && (
        lowerCompact.includes("viewer/token result: lost") ||
        lowerCompact.includes("result: lost") ||
        lowerCompact.includes("outcome: lost") ||
        lowerCompact.includes("hull ended at zero")
    )) {
        const battleId = context.battle_id ? ` ${context.battle_id}` : "";
        return [
            `Battle${battleId} should be treated as a loss for the loaded user/viewer side.`,
            "I am not counting this as a kill or a successful farm result.",
            "",
            "What to test next:",
            "Keep the same ship, target/player matchup, and battle type, then change only one real STFC variable at a time: captain/bridge, below deck, forbidden tech, chaos tech, active exo/timed boost, or target level.",
            "For PvP defender logs, compare the owner/defender side stats first. Do not judge the fight from the initiator row unless the owner was actually the initiator.",
            "",
            `Reason: ${reason}`,
        ].join("\n");
    }

    return null;
}

function lineMatch(text: string, pattern: RegExp) {
    const match = text.match(pattern);
    return match?.[1]?.trim();
}

function sectionBetween(text: string, start: string, end: string) {
    const startIndex = text.indexOf(start);
    if (startIndex < 0) return "";
    const bodyStart = startIndex + start.length;
    const endIndex = text.indexOf(end, bodyStart);
    return (endIndex >= 0 ? text.slice(bodyStart, endIndex) : text.slice(bodyStart)).trim();
}

function firstUsefulLines(text: string, maxLines = 5) {
    return text
        .split(/\r?\n/)
        .map((line) => line.trim())
        .filter((line) => line && !/^[-:*_\s]+$/.test(line))
        .slice(0, maxLines);
}

function battleLogQuestionIntent(question: unknown) {
    const text = String(question ?? "").toLowerCase();
    if (/\b(crew|officer|setup|build|recommend|test|change|use)\b/.test(text)) return "crew";
    if (/\b(buff|trigger|ability|proc|fired|repair|mitigation|crit|damage|iso|apex|shield|hull)\b/.test(text)) return "mechanics";
    if (/\b(why|explain|how|learn)\b/.test(text)) return "explain";
    return "summary";
}

function buildBattleLogFactAnswer(payload: any, reason?: string) {
    const context = payload?.context ?? {};
    const text = String(context.compact_battle_context ?? "");
    if (!text.trim()) return null;

    const battleId = lineMatch(text, /^Battle database id:\s*(.+)$/im) ?? context.battle_id ?? "unknown";
    const winnerSide = lineMatch(text, /^Winner side:\s*(.+)$/im) ?? "unknown";
    const viewerSide = lineMatch(text, /^Viewer\/token side:\s*(.+)$/im) ?? "unknown";
    const viewerResult = lineMatch(text, /^Viewer\/token result:\s*(.+)$/im) ?? "unknown";
    const viewerDamage = lineMatch(text, /^Viewer\/token damage dealt\/taken:\s*(.+)$/im) ?? "n/a";
    const viewerRepair = lineMatch(text, /^Viewer\/token hull repair:\s*(.+)$/im) ?? "n/a";
    const rounds = lineMatch(text, /^Rounds:\s*(.+)$/im) ?? "n/a";
    const attacks = lineMatch(text, /^Attacks:\s*(.+)$/im) ?? "n/a";
    const crit = lineMatch(text, /^Critical hit rate:\s*(.+)$/im) ?? "n/a";
    const mitigation = lineMatch(text, /^Average mitigation:\s*(.+)$/im) ?? "n/a";
    const totalRepair = lineMatch(text, /^Hull repair total:\s*(.+)$/im) ?? "n/a";
    const ships = firstUsefulLines(sectionBetween(text, "Ships and officers:", "Buffs:"), 4);
    const buffs = firstUsefulLines(sectionBetween(text, "Buffs:", "Crew suggestions:"), 4);
    const crewSuggestions = firstUsefulLines(sectionBetween(text, "Crew suggestions:", "Battle log summary:"), 4);
    const battleSummary = firstUsefulLines(sectionBetween(text, "Battle log summary:", "\n\nQuestion:"), 6);
    const intent = battleLogQuestionIntent(payload?.question);
    const isLoss = /^lost$/i.test(viewerResult) || /lost/i.test(viewerResult);

    const lines: string[] = [];
    lines.push(`Battle ${battleId}: viewer/token side ${viewerResult}.`);
    lines.push(`Focal side: ${viewerSide}. Winner side: ${winnerSide}.`);
    lines.push(`Viewer exchange: ${viewerDamage} damage dealt/taken. Viewer hull repair: ${viewerRepair}.`);
    lines.push(`Parsed fight shape: ${rounds} rounds, ${attacks} attacks, ${crit} crit rate, ${mitigation} average mitigation, ${totalRepair}.`);

    if (ships.length) {
        lines.push("");
        lines.push("Ships/officers found:");
        lines.push(...ships);
    }

    if (intent === "mechanics" || intent === "explain" || intent === "summary") {
        if (buffs.length) {
            lines.push("");
            lines.push("Important buffs/ability rows shown by the parser:");
            lines.push(...buffs);
        }
        if (battleSummary.length) {
            lines.push("");
            lines.push("Battle-event summary:");
            lines.push(...battleSummary);
        }
    }

    if (intent === "crew" || intent === "explain" || intent === "summary") {
        lines.push("");
        if (crewSuggestions.length) {
            lines.push("Crew/test guidance from this parsed log:");
            lines.push(...crewSuggestions);
        } else if (isLoss) {
            lines.push("Crew/test guidance: do not count this as a successful setup. Keep the target and ship constant, then change one STFC variable at a time: bridge, below deck, FT/CT, exo, or target level.");
        } else {
            lines.push("Crew/test guidance: this single battle can describe what happened, but it should not prove a crew is best by itself. Compare against repeated battles under the same ship, target, FT/CT, and exos.");
        }
    }

    if (isLoss) {
        lines.push("");
        lines.push("Important: because the viewer/token result is LOST, this is not a kill, not a safe farming result, and not evidence that the setup works yet.");
    }

    if (reason) {
        lines.push("");
        lines.push(`Reason: ${reason}`);
    }

    return lines.join("\n");
}

function shouldUseRuleBasedAnswer(payload: any, answer: string) {
    const generic =
        /(total hits|successful hits|shields are active|maintain.*health|reduce.*target.*health|defensive measures|maintain control|strategies?|standard-issue|focus on tactics|armor|manual shield|evasion|positioning|ship systems|quick repairs|current setup is optimal|health system|hull design|hull maintenance|incoming fire|layers of protection|damage control|sufficient resources|tokens for shields|weapons and other critical items)/i;
    if (generic.test(answer)) return true;
    if (payload?.feature === "battle-log-detail" && buildEvidencePreamble(payload) && answer.length < 160) return true;
    return false;
}

function summarizeAiContext(payload: any) {
    const context = payload?.context ?? {};
    const parts: string[] = [];
    const arrays = [
        ["supported findings", context.supported_findings],
        ["unsafe findings", context.unsafe_findings],
        ["baseline runs", context.baseline_runs],
        ["observed rows", context.observed_battle_summary ?? context.observed_rows],
        ["nearby rows", context.nearby_battle_summary ?? context.nearby_rows],
        ["selected battles", context.selected_battles],
    ];
    for (const [label, value] of arrays) {
        if (Array.isArray(value)) parts.push(`${value.length} ${label}`);
    }
    if (context.battle_id) parts.push(`battle ${context.battle_id}`);
    if (typeof context.compact_battle_context === "string" && context.compact_battle_context.trim()) {
        parts.push(`${compactMetric(context.compact_battle_context.length, 1)} chars of compact battle context`);
    }
    if (context.selected_ship?.name ?? context.selected_ship) {
        parts.push(`ship ${context.selected_ship?.name ?? context.selected_ship}`);
    }
    if (context.selected_target?.name ?? context.selected_target) {
        parts.push(`target ${context.selected_target?.name ?? context.selected_target}`);
    }
    return parts.length ? parts.join(", ") : "no compact evidence counts were provided";
}

function buildContextLimitAnswer(payload: any, payloadBytes: number, maxBytes: number) {
    return {
        source: "local-context-limit",
        degraded: true,
        context_too_large: true,
        answer: [
            "This AskAI request had more context than the local model should safely receive, so I did not send it to the AI.",
            `Loaded context: ${summarizeAiContext(payload)}.`,
            `Request size: ${compactMetric(payloadBytes, 1)} bytes; current limit: ${compactMetric(maxBytes, 1)} bytes.`,
            "High-level next step: narrow the page filters, select fewer battles, or ask about one ship and one target so the AI can use the actual local-sync evidence instead of a bloated dump.",
        ].join("\n"),
    };
}

function buildLocalAiPrompt(payload: any) {
    const maxAnswerChars = Number.isFinite(AI_MAX_ANSWER_CHARS)
        ? Math.max(1200, Math.min(AI_MAX_ANSWER_CHARS, 6000))
        : 3200;
    const maxContextChars = Number.isFinite(LOCAL_AI_CONTEXT_CHARS)
        ? Math.max(900, Math.min(LOCAL_AI_CONTEXT_CHARS, 2400))
        : 1800;
    if (payload.feature === "crew-evidence-v2") {
        return metricPrompt + payload.question;
    }
    const contextJson = JSON.stringify(buildLocalAiContext(payload), null, 2);
    const trimmedContext = contextJson.length > maxContextChars
        ? middleTruncateText(contextJson, maxContextChars)
        : contextJson;

    return [
        "You are STFC AI Assist. Answer like a helpful game helper, but use ONLY LOCAL_SYNC_CONTEXT facts.",
        "No guessing hidden research, buildings, officer levels, mechanics, lore, or generic combat tips.",
        "If data is missing, say what is missing. If the user lost, call it a loss.",
        "For grinding: survival and low net hull per kill beat fast rounds. Rounds are only a tie-breaker.",
        "For crew advice: compare sample size, hull cost, trade, mitigation, crit, and confidence.",
        `Keep the answer under ${maxAnswerChars} characters.`,
        "",
        `FEATURE: ${payload.feature}`,
        "",
        "USER_QUESTION:",
        payload.question,
        "",
        "LOCAL_SYNC_CONTEXT:",
        trimmedContext,
    ].join("\n");
}

async function callLocalStfcAi(payload: any) {
    const maxAnswerChars = Number.isFinite(AI_MAX_ANSWER_CHARS)
        ? Math.max(1200, Math.min(AI_MAX_ANSWER_CHARS, 6000))
        : 3200;

    const localAiUrl =
        process.env.LOCAL_AI_CHAT_URL?.trim() ||
        process.env.STFC_LOCAL_AI_CHAT_URL?.trim() ||
        "http://127.0.0.1:8082/chat";
    const configuredTimeout = LOCAL_AI_TIMEOUT_MS;
    const timeoutMs = Number.isFinite(configuredTimeout)
        ? Math.max(5_000, Math.min(configuredTimeout, 55_000))
        : 35_000;
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), timeoutMs);

    try {
        const upstream = await fetch(localAiUrl, {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({
                prompt: buildLocalAiPrompt(payload),
                max_new_tokens: payload.feature === "crew-evidence-v2" ? 18 : Math.min(700, Math.ceil(maxAnswerChars / 4)),
                max_tokens: payload.feature === "crew-evidence-v2" ? 18 : Math.min(700, Math.ceil(maxAnswerChars / 4)),
                num_predict: payload.feature === "crew-evidence-v2" ? 18 : Math.min(700, Math.ceil(maxAnswerChars / 4)),
                max_length: Math.min(1200, Math.ceil(maxAnswerChars / 2)),
                temperature: 0.2,
            }),
            signal: controller.signal,
        });
        const text = await upstream.text();
        if (!upstream.ok) {
            throw new Error(`Local AI returned ${upstream.status}: ${text.slice(0, 400)}`);
        }
        let parsed: any = text;
        try {
            parsed = JSON.parse(text);
        } catch {
            // Plain text response is fine.
        }
        const rawAnswer = extractAiText(parsed).trim() || text.trim();
        let answer = `${buildEvidencePreamble(payload)}${sanitizeStfcAiAnswer(rawAnswer)}`.trim();
        let source = "local-openvino-npu";
        if (payload?.feature === "battle-log-detail") {
            const battleFacts = buildBattleLogFactAnswer(payload);
            if (battleFacts && answer) {
                const factLead = battleFacts.split("\n").slice(0, 4).join("\n");
                answer = `${factLead}\n\n${answer}`;
            }
        }
        if (payload?.feature === "stfc-ai-assist-public") {
            const candidates = localAiCandidates(payload.context ?? {});
            if ((candidates.exact.length || candidates.nearby.length) && answer) {
                const evidenceLead = buildObservedEvidenceAnswer(payload).split("\n").slice(0, 2).join("\n");
                answer = `${evidenceLead}\n\n${answer}`;
                source = "local-openvino-npu";
            }
        }
        answer = truncateText(answer, maxAnswerChars);
        if (!answer) throw new Error("Local AI returned an empty answer");
        return {
            source,
            answer,
            degraded: false,
            evidence_source: "local-sync",
        };
    } finally {
        clearTimeout(timeout);
    }
}

function eventAllianceScope(alias: string, client?: ApiClient) {
    if (!client || client.id === 0) {
        return { sql: "", params: [] as any[] };
    }

    const enforceAllianceScope =
        envFlag("STFC_ENFORCE_ALLIANCE_SCOPING", false) &&
        !!client.alliance_id;

    const legacyOwnerAlliance =
        process.env.STFC_LEGACY_UNSCOPED_ALLIANCE_ID?.trim() ||
        "default";

    const ownClauses = [
        `${alias}.uploader_api_client_id = ?`
    ];

    const params: any[] = [client.id];

    if (client.player_id) {
        ownClauses.push(
            `(${alias}.uploader_api_client_id IS NULL AND ${alias}.uploader_player_id = ?)`
        );
        params.push(client.player_id);
    }

    const sharedClauses = [
        "owner.is_active = 1",
        "owner.battlelogs_shared = 1",
        `(owner.id = ${alias}.uploader_api_client_id OR (` +
        `${alias}.uploader_api_client_id IS NULL ` +
        `AND owner.player_id IS NOT NULL ` +
        `AND owner.player_id = ${alias}.uploader_player_id))`,
    ];

    const legacyClauses = [
        `${alias}.uploader_api_client_id IS NULL`
    ];

    if (enforceAllianceScope) {
        legacyClauses.length = 0;

        legacyClauses.push(
            `(${alias}.uploader_api_client_id IS NULL ` +
            `AND ${alias}.uploader_alliance_id = ?)`
        );
        params.push(client.alliance_id);

        if (client.alliance_id === legacyOwnerAlliance) {
            legacyClauses.push(
                `(${alias}.uploader_api_client_id IS NULL ` +
                `AND ${alias}.uploader_player_id IS NULL ` +
                `AND ${alias}.uploader_alliance_id IS NULL)`
            );
        }
    }
    

    return {
        sql: ` AND (
            (${ownClauses.join(" OR ")})
            OR EXISTS (
                SELECT 1
                FROM api_clients owner
                WHERE ${sharedClauses.join(" AND ")}
            )
            OR ${legacyClauses.join(" OR ")}
        )`,
        params,
    };
}

function analysisAccess(client?: ApiClient) {
    return authorizedEventIds(client,envFlag("STFC_ENFORCE_ALLIANCE_SCOPING",false),
        process.env.STFC_LEGACY_UNSCOPED_ALLIANCE_ID?.trim() || "default");
}
function parsedAnalysisScope(client?: ApiClient, days=0, eventId?: number) {
    const access=analysisAccess(client);
    return {sql:`SELECT pb.event_id FROM main.stfc_parsed_battles pb
        WHERE pb.event_id IN (${access.sql})
        ${days>0?"AND pb.battle_time >= date('now', ?) AND datetime(pb.battle_time) >= datetime('now', ?)":""}
        ${eventId===undefined?"":"AND pb.event_id=?"}`,
        params:[...access.params,...(days>0?[`-${days} days`,`-${days} days`]:[]),...(eventId===undefined?[]:[eventId])]};
}

function firstValue<T>(values: T[]) {
    return values.find((value) => value !== undefined && value !== null && value !== "") ?? null;
}

function deployedFleetValues(fleetData: any) {
    const deployedFleets = fleetData?.deployed_fleets;
    if (deployedFleets && typeof deployedFleets === "object") {
        return Object.values(deployedFleets) as any[];
    }

    return fleetData?.deployed_fleet ? [fleetData.deployed_fleet] : [];
}

function collectFleetUids(fleetData: any) {
    return deployedFleetValues(fleetData)
        .map((fleet: any) => fleet?.uid)
        .filter(Boolean);
}

function formatName(entry: any, fallback: any = null) {
    const name = typeof entry === "string" ? entry : entry?.name;
    const allianceTag = typeof entry === "object" ? entry?.alliance_tag : undefined;

    if (name && allianceTag) return `[${allianceTag}] ${name}`;
    if (name) return name;
    return fallback ? String(fallback) : "Unknown";
}

function lookupName(names: any, ids: any[]) {
    for (const id of ids) {
        if (!id) continue;
        const entry = names?.[String(id)] ?? names?.[id];
        if (entry) return formatName(entry, id);
    }
    return null;
}

function getBattleDisplayNames(raw: any) {
    const journal = raw?.journal ?? raw ?? {};
    const names = raw?.names ?? journal?.names ?? {};

    const attackerIds = [
        journal?.attacker?.id,
        journal?.initiator_id,
        ...collectFleetUids(journal?.initiator_fleet_data),
    ];

    const defenderIds = [
        journal?.defender?.id,
        journal?.target_id,
        ...collectFleetUids(journal?.target_fleet_data),
    ];

    const attacker =
        journal?.attacker?.name ??
        lookupName(names, attackerIds) ??
        firstValue(attackerIds) ??
        "Unknown";

    const defender =
        journal?.defender?.name ??
        lookupName(names, defenderIds) ??
        firstValue(defenderIds) ??
        "Unknown";

    return {
        attacker: String(attacker),
        defender: String(defender),
    };
}

function lookupTranslation(table: any, id: unknown, key: string) {
    const numericId = Number(id);
    if (!Array.isArray(table) || !Number.isFinite(numericId)) return null;

    return table.find((entry: any) => Number(entry?.id) === numericId && entry?.key === key)?.text ?? null;
}

function unknownGameId(id: unknown) {
    const value = String(id ?? "").trim();
    return value ? `Unknown ${value}` : "Unknown";
}

function lookupBattleBuffName(buffId: unknown, activatorId: unknown) {
    const gd: any = gameData as any;
    const buff = Number(buffId);
    const activator = Number(activatorId);
    if (!Number.isFinite(buff)) return null;

    const research = Number.isFinite(activator) ? gd?.research?.[activator] : null;
    if (research) {
        const activatorDisplayName =
            lookupTranslation(gd?.translations?.research, research?.research_tree?.loca_id, "research_tree_name")
            ?? unknownGameId(research?.research_tree?.loca_id ?? activator);
        const buffDisplayName =
            lookupTranslation(gd?.translations?.research, research?.loca_id, "research_project_name")
            ?? unknownGameId(buff);
        return { type: "research", activatorDisplayName, buffDisplayName };
    }

    const building = Number.isFinite(activator) ? gd?.building?.[activator] : null;
    if (building) {
        const activatorDisplayName =
            lookupTranslation(gd?.translations?.starbase_modules, activator, "starbase_module_name")
            ?? unknownGameId(activator);
        const buildingBuff = Array.isArray(building?.buffs)
            ? building.buffs.find((entry: any) => Number(entry?.id) === buff)
            : null;
        const buffDisplayName =
            lookupTranslation(gd?.translations?.starbase_modules, buildingBuff?.loca_id, "starbase_module_buff_name")
            ?? unknownGameId(buff);
        return { type: "building", activatorDisplayName, buffDisplayName };
    }

    const officer = Number.isFinite(activator) ? gd?.officer?.[activator] : null;
    if (officer) {
        const activatorDisplayName =
            lookupTranslation(gd?.translations?.officer_names, officer?.loca_id, "officer_name")
            ?? unknownGameId(activator);
        const abilities = [officer?.captain_ability, officer?.ability, officer?.below_decks_ability].filter(Boolean);
        const ability = abilities.find((entry: any) => Number(entry?.id) === buff);
        const buffDisplayName =
            lookupTranslation(gd?.translations?.officer_buffs, ability?.loca_id, "officer_ability_name")
            ?? unknownGameId(buff);
        return { type: "officer", activatorDisplayName, buffDisplayName };
    }

    const forbiddenTech = Number.isFinite(activator) ? gd?.forbidden_tech?.[activator] : null;
    if (forbiddenTech) {
        const activatorDisplayName =
            lookupTranslation(gd?.translations?.forbidden_tech, forbiddenTech?.loca_id, "forbidden_tech_name")
            ?? unknownGameId(activator);
        const forbiddenBuff = Array.isArray(forbiddenTech?.buffs)
            ? forbiddenTech.buffs.flatMap((group: any) => Array.isArray(group?.buffs) ? group.buffs : [])
                .find((entry: any) => Number(entry?.id) === buff)
            : null;
        const buffDisplayName =
            lookupTranslation(gd?.translations?.forbidden_tech, forbiddenBuff?.loca_id, "forbidden_tech_buff_name")
            ?? lookupTranslation(gd?.translations?.forbidden_tech, buff, "forbidden_tech_buff_name")
            ?? lookupTranslation(gd?.translations?.forbidden_tech, forbiddenTech?.loca_id, "forbidden_tech_buff_name")
            ?? unknownGameId(buff);
        return { type: "forbidden_tech", activatorDisplayName, buffDisplayName };
    }

    const consumable = Array.isArray(gd?.consumable_summary)
        ? gd.consumable_summary.find((entry: any) => Number(entry?.id) === buff)
        : null;
    if (consumable) {
        const buffDisplayName =
            lookupTranslation(gd?.translations?.consumables, consumable?.loca_id, "consumable_name")
            ?? unknownGameId(buff);
        return {
            type: "consumable",
            activatorDisplayName: Number(activator) === -1 ? "Consumable" : unknownGameId(activator),
            buffDisplayName,
        };
    }

    return null;
}

function hashDiscordBindCode(code: string) {
    return createHash("sha256").update(`stfc-discord-bind:${code.trim()}`).digest("hex");
}

function generateDiscordBindCode() {
    return String(randomBytes(4).readUInt32BE(0) % 1_000_000).padStart(6, "0");
}

function lookupHostileName(hostile: any) {
    const name =
        lookupTranslation((gameData as any)?.translations?.ships, hostile?.loca_id, "ship_name") ??
        lookupTranslation((gameData as any)?.translations?.officer_names, hostile?.loca_id, "officer_name");
    const level = Number(hostile?.level);

    if (name && Number.isFinite(level) && level > 0) return `${name} (${level})`;
    return name;
}

function firstObjectValue(value: any) {
    if (!value || typeof value !== "object") return null;
    return Object.values(value).find((entry) => entry && typeof entry === "object") ?? null;
}

function positiveNumbers(values: unknown[]) {
    return values
        .map((value) => Number(value))
        .filter((value) => Number.isFinite(value) && value > 0);
}

function componentScore(hostile: any, components: number[]) {
    if (!components.length) return 0;

    const hostileComponents = positiveNumbers((hostile?.components ?? []).map((component: any) => component?.id));
    if (!hostileComponents.length) return 0;

    const hostileSet = new Set(hostileComponents);
    let score = 0;
    for (const component of components) {
        if (hostileSet.has(component)) score += 1;
    }

    return score;
}

function resolveHostileFleetName(fleet: any) {
    if (!fleet || typeof fleet !== "object") return null;

    const level = Number(Object.values(fleet.ship_levels ?? {})[0]);
    const systemId = Number(fleet.node_address?.system);
    const components = positiveNumbers(Object.values(fleet.ship_components ?? {}).flatMap((entry: any) => entry ?? []));

    const systemHostiles = Number.isFinite(systemId)
        ? ((gameData as any)?.system?.[systemId]?.hostiles ?? [])
        : [];
    const allHostiles = Object.values((gameData as any)?.hostile ?? {});
    const pool = systemHostiles.length
        ? systemHostiles.map((hostile: any) => (gameData as any)?.hostile?.[hostile?.id] ?? hostile)
        : allHostiles;

    const candidates = pool
        .filter((hostile: any) => !Number.isFinite(level) || Number(hostile?.level) === level)
        .map((hostile: any) => ({
            hostile,
            score: componentScore(hostile, components),
        }))
        .filter((entry) => !components.length || entry.score > 0)
        .sort((a, b) => b.score - a.score);

    return lookupHostileName(candidates[0]?.hostile) ?? null;
}

function isPlaceholderBattleName(value: unknown) {
    const text = String(value ?? "").trim();
    return (
        !text ||
        /^unknown$/i.test(text) ||
        /^target\s+\d+$/i.test(text) ||
        /^[a-z]{2,}[_-]\d+$/i.test(text)
    );
}

function fallbackHostileLabel(value: unknown) {
    const text = String(value ?? "").trim();
    const match = text.match(/^[a-z]{2,}[_-](\d+)$/i);
    return match ? `Level ${match[1]} Hostile` : null;
}

function getBattleDisplayLabels(raw: any, shipRows: any[] = []) {
    const displayNames = getBattleDisplayNames(raw);
    const journal = raw?.journal ?? raw ?? {};
    const initiatorFleet = firstObjectValue(journal?.initiator_fleet_data?.deployed_fleets) ?? journal?.initiator_fleet_data?.deployed_fleet;
    const targetFleet = firstObjectValue(journal?.target_fleet_data?.deployed_fleets) ?? journal?.target_fleet_data?.deployed_fleet;

    const sideLabel = (side: "initiator" | "target", current: string, fleet: any) => {
        const sideRows = shipRows.filter((ship) => ship?.side === side);
        const rowLabel = sideRows
            .flatMap((ship) => [ship.display_name, ship.player_name, ship.ship_name, ship.player_id])
            .find((value) => value && !isPlaceholderBattleName(value));

        if (!isPlaceholderBattleName(current)) return current;
        if (rowLabel) return String(rowLabel);

        const hostileName = resolveHostileFleetName(fleet);
        if (hostileName) return hostileName;

        return fallbackHostileLabel(current) ?? fallbackHostileLabel(sideRows[0]?.player_id) ?? current;
    };

    return {
        attacker: sideLabel("initiator", displayNames.attacker, initiatorFleet),
        defender: sideLabel("target", displayNames.defender, targetFleet),
    };
}

function baseHullHealth(hullId: unknown, level: unknown) {
    const numericHullId = Number(hullId);
    const numericLevel = Number(level);

    if (!Number.isFinite(numericHullId) || !Number.isFinite(numericLevel)) {
        return null;
    }

    const ship = (gameData as any)?.ship?.[numericHullId];
    const levelRow = ship?.levels?.find((entry: any) => Number(entry?.level) === numericLevel);
    const health = Number(levelRow?.health);

    return Number.isFinite(health) && health > 0 ? health : null;
}

function summarizeHullAboveBase(shipRows: any[]) {
    const values = shipRows
        .map((ship) => {
            const base = baseHullHealth(ship.hull_id, ship.ship_level);
            const maxHull = Number(ship.max_hhp);
            if (!base || !Number.isFinite(maxHull) || maxHull <= 0) return null;

            const aboveBasePct = maxHull / base - 1;
            return {
                display_name: ship.display_name ?? ship.player_name ?? ship.ship_name ?? null,
                ship_name: ship.ship_name ?? null,
                hull_id: ship.hull_id ?? null,
                ship_level: ship.ship_level ?? null,
                base_hhp: base,
                max_hhp: maxHull,
                hull_above_base_pct: aboveBasePct,
            };
        })
        .filter(Boolean) as any[];

    if (!values.length) {
        return {
            hull_above_base_ship_count: 0,
            avg_hull_above_base_pct: null,
            max_hull_above_base_pct: null,
            max_hull_above_base_label: null,
        };
    }

    const max = values.reduce((best, current) =>
        current.hull_above_base_pct > best.hull_above_base_pct ? current : best
    );

    return {
        hull_above_base_ship_count: values.length,
        avg_hull_above_base_pct:
            values.reduce((sum, value) => sum + value.hull_above_base_pct, 0) / values.length,
        max_hull_above_base_pct: max.hull_above_base_pct,
        max_hull_above_base_label: max.display_name ?? max.ship_name ?? "ship",
    };
}

function summarizeShipVisuals(shipRows: any[]) {
    return shipRows
        .slice(0, 6)
        .map((ship) => ({
            side: ship.side ?? null,
            display_name: ship.display_name ?? ship.player_name ?? null,
            player_name: ship.player_name ?? null,
            ship_name: ship.ship_name ?? null,
            hull_id: ship.hull_id ?? null,
            ship_level: ship.ship_level ?? null,
        }))
        .filter((ship) => ship.display_name || ship.ship_name || ship.hull_id);
}

function matchingPlayerNames(search: string, displayNames: { attacker: string; defender: string }, shipRows: any[]) {
    const needle = search.trim().toLowerCase();
    if (!needle) return [];

    const candidates = [
        displayNames.attacker,
        displayNames.defender,
        ...shipRows.flatMap((ship) => [
            ship.display_name,
            ship.player_name,
            ship.ship_name,
            ship.player_id,
        ]),
    ]
        .filter(Boolean)
        .map((value) => String(value));

    return Array.from(new Set(candidates.filter((value) => value.toLowerCase().includes(needle))));
}

function authRequired() {
    const value = process.env.STFC_REQUIRE_API_CLIENT_AUTH;
    if (value === undefined) return true;
    return !["0", "false", "no", "off"].includes(value.trim().toLowerCase());
}

function requestToken(req: Request) {
    const authorization = req.get("authorization") ?? "";
    const bearerMatch = authorization.match(/^Bearer\s+(.+)$/i);
    const queryToken = typeof req.query.token === "string" ? req.query.token : undefined;

    return (
        bearerMatch?.[1] ??
        req.get("x-api-key") ??
        req.get("x-stfc-token") ??
        req.get("x-stfc-sync-token") ??
        req.get("stfc-sync-token") ??
        queryToken ??
        ""
    ).trim();
}

function envApiClientForToken(token: string): ApiClient | undefined {
    const allowedTokens = [
        process.env.LOCAL_SYNC_API_TOKEN,
        process.env.STFC_LOCAL_SYNC_API_TOKEN,
        process.env.STFC_API_KEY,
        process.env.STFC_SYNC_TOKEN,
        process.env.STFC_ADMIN_TOKEN,
    ]
        .map((value) => value?.trim())
        .filter((value): value is string => Boolean(value));

    if (!allowedTokens.includes(token)) return undefined;

    return {
        id: 0,
        display_name: "env-local-sync",
        player_id: null,
        alliance_id: process.env.STFC_ENV_CLIENT_ALLIANCE_ID?.trim() || process.env.STFC_LOCAL_SYNC_ALLIANCE_ID?.trim() || null,
        can_read_mcp: 1,
        can_write_mcp: 1,
        battlelogs_shared: 1,
    };
}

const clientActivityQueuedAt = new Map<number, number>();
function apiClientForToken(token: string): ApiClient | undefined {
    const cleanToken = token.trim();
    if (!cleanToken) return undefined;

    const client = db.prepare(`
        SELECT id, display_name, player_id, alliance_id, can_read_mcp, can_write_mcp, battlelogs_shared
        FROM api_clients
        WHERE api_key = ? AND is_active = 1
    `).get(cleanToken) as ApiClient | undefined;

    if (!client) {
        return envApiClientForToken(cleanToken);
    }

    const now = Date.now();
    if (now - (clientActivityQueuedAt.get(client.id) ?? 0) >= 60000) {
        clientActivityQueuedAt.set(client.id, now);
        // Authentication remains a live read; optional telemetry must not wait for a SQLite writer lock.
        void maintenance.activity(client.id).catch(() => console.warn("Deferred client activity update failed"));
    }

    return client;
}

function payloadSyncToken(body: any) {
    const payload = body?.payload && typeof body.payload === "object" ? body.payload : {};
    const candidates = [
        body?.stfc_sync_token,
        body?.stfcSyncToken,
        body?.sync_token,
        body?.syncToken,
        body?.api_token,
        body?.apiToken,
        body?.token,
        payload?.stfc_sync_token,
        payload?.stfcSyncToken,
        payload?.sync_token,
        payload?.syncToken,
        payload?.api_token,
        payload?.apiToken,
        payload?.token,
    ];

    for (const candidate of candidates) {
        const token = typeof candidate === "string" ? candidate.trim() : "";
        if (token) return token;
    }

    return "";
}

function requireApiClient(req: Request, res: Response, next: NextFunction) {
    if (!authRequired()) {
        next();
        return;
    }

    const token = requestToken(req);
    if (!token) {
        res.status(401).json({ error: "API token required" });
        return;
    }

    const client = apiClientForToken(token);
    if (!client) {
        res.status(403).json({ error: "API token invalid or inactive" });
        return;
    }

    res.locals.apiClient = client;
    next();
}

function optionalApiClient(req: Request, res: Response, next: NextFunction) {
    const token = requestToken(req);
    if (!token) {
        next();
        return;
    }

    const client = apiClientForToken(token);
    if (!client) {
        res.status(403).json({ error: "API token invalid or inactive" });
        return;
    }

    res.locals.apiClient = client;
    next();
}

function envBool(name: string, fallback: boolean) {
    const value = process.env[name];
    if (value === undefined) return fallback;
    return !["0", "false", "no", "off"].includes(value.trim().toLowerCase());
}

function settingValue(key: string, fallback: string | null = null) {
    try {
        const row = db.prepare("SELECT value FROM stfc_app_settings WHERE key = ?").get(key) as { value: string | null } | undefined;
        return row?.value ?? fallback;
    } catch {
        return fallback;
    }
}

function setSettingValue(key: string, value: string | null) {
    db.prepare(`
        INSERT INTO stfc_app_settings (key, value, updated_at)
        VALUES (?, ?, CURRENT_TIMESTAMP)
        ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = CURRENT_TIMESTAMP
    `).run(key, value);
}

function settingBool(key: string, envName: string, fallback: boolean) {
    const value = settingValue(key, process.env[envName] ?? (fallback ? "1" : "0"));
    return !["0", "false", "no", "off"].includes(String(value ?? "").trim().toLowerCase());
}

function quickScanServiceSettings(client?: ApiClient) {
    const allowedAllianceId = String(settingValue(
        "quick_scan_allowed_alliance_id",
        process.env.STFC_QUICK_SCAN_ALLOWED_ALLIANCE_ID ?? "",
    ) ?? "").trim();
    const allowedApiClientId = Number(String(settingValue(
        "quick_scan_allowed_api_client_id",
        process.env.STFC_QUICK_SCAN_ALLOWED_API_CLIENT_ID ?? "",
    ) ?? "").trim());

    return {
        enabled: settingBool("quick_scan_service_enabled", "STFC_QUICK_SCAN_ENABLED", true),
        require_token: settingBool("quick_scan_require_token", "STFC_QUICK_SCAN_REQUIRE_TOKEN", true),
        allowed_alliance_id: allowedAllianceId || null,
        allowed_api_client_id: Number.isFinite(allowedApiClientId) && allowedApiClientId > 0 ? allowedApiClientId : null,
        client_alliance_id: client?.alliance_id ?? null,
        client_api_client_id: client?.id ?? null,
        can_manage: !authRequired() || Number(client?.can_write_mcp ?? 0) === 1,
    };
}

function quickScanAccess(client?: ApiClient) {
    const settings = quickScanServiceSettings(client);
    if (!settings.enabled) {
        return { ok: false, status: 403, error: "Quickscan service is disabled", settings };
    }

    if (settings.require_token && !client && authRequired()) {
        return { ok: false, status: 401, error: "Quickscan token required", settings };
    }

    if (settings.allowed_alliance_id && client?.alliance_id !== settings.allowed_alliance_id) {
        return { ok: false, status: 403, error: "Quickscan token is not allowed for this alliance", settings };
    }

    if (settings.allowed_api_client_id && client?.id !== settings.allowed_api_client_id) {
        return { ok: false, status: 403, error: "Quickscan token is not allowed for this service", settings };
    }

    return { ok: true, status: 200, error: null, settings };
}

function requireQuickScanReadClient(req: Request, res: Response, next: NextFunction) {
    if (quickScanServiceSettings().require_token && authRequired()) {
        requireApiClient(req, res, next);
        return;
    }
    optionalApiClient(req, res, next);
}

function parseJsonOrNull(value: unknown) {
    if (!value || typeof value !== "string") return null;
    try {
        return JSON.parse(value);
    } catch {
        return null;
    }
}

function quickScanRow(row: any) {
    const decoded = parseJsonOrNull(row.decoded_json);
    const raw = parseJsonOrNull(row.raw_json);
    const resources = parseJsonOrNull(row.resources_json);
    const payload = raw?.payload && typeof raw.payload === "object" ? raw.payload : raw;
    const ownerUserId = row.owner_user_id ?? decoded?.ownerUserId ?? decoded?.owner_user_id ?? payload?.owner_user_id ?? row.player_id ?? null;
    const ownerId = row.owner_id ?? decoded?.ownerId ?? decoded?.owner_id ?? payload?.owner_id ?? row.player_id ?? ownerUserId ?? null;
    let knownPlayer: any = null;
    if (ownerId || ownerUserId) {
        try {
            knownPlayer = db.prepare(`
                SELECT player_id, player_name, player_level, ops_level, alliance_id
                FROM stfc_player_profile_snapshots
                WHERE player_id IN (?, ?)
                ORDER BY captured_at DESC
                LIMIT 1
            `).get(ownerId, ownerUserId);
            if (!knownPlayer) {
                knownPlayer = db.prepare(`
                    SELECT player_id, player_name, level AS player_level, ops_level, alliance_id
                    FROM stfc_alliance_event_player_scores
                    WHERE player_id IN (?, ?)
                    ORDER BY updated_at DESC
                    LIMIT 1
                `).get(ownerId, ownerUserId);
            }
        } catch {
            knownPlayer = null;
        }
    }

    return {
        ...row,
        id: row.scan_id,
        captured_at: row.updated_at ?? row.created_at,
        owner_user_id: ownerUserId,
        owner_id: ownerId,
        owner_name: row.owner_name ?? decoded?.ownerName ?? decoded?.owner_name ?? payload?.owner_name ?? row.player_name ?? knownPlayer?.player_name ?? null,
        owner_level: row.owner_level ?? decoded?.ownerLevel ?? decoded?.owner_level ?? payload?.owner_level ?? row.level ?? knownPlayer?.player_level ?? knownPlayer?.ops_level ?? null,
        owner_alliance_id: row.owner_alliance_id ?? decoded?.ownerAllianceId ?? decoded?.owner_alliance_id ?? payload?.owner_alliance_id ?? knownPlayer?.alliance_id ?? null,
        num_drydocks: row.num_drydocks ?? decoded?.numDrydocks ?? decoded?.num_drydocks ?? payload?.num_drydocks ?? null,
        num_defence_platforms: row.num_defence_platforms ?? decoded?.numDefencePlatforms ?? decoded?.num_defence_platforms ?? payload?.num_defence_platforms ?? null,
        current_shield_hp: row.current_shield_hp ?? decoded?.currentShieldHp ?? decoded?.current_shield_hp ?? payload?.current_shield_hp ?? null,
        max_shield_hp: row.max_shield_hp ?? decoded?.maxShieldHp ?? decoded?.max_shield_hp ?? payload?.max_shield_hp ?? null,
        current_hp: row.current_hp ?? decoded?.currentHp ?? decoded?.current_hp ?? payload?.current_hp ?? null,
        max_hp: row.max_hp ?? decoded?.maxHp ?? decoded?.max_hp ?? payload?.max_hp ?? null,
        resources: resources ?? decoded?.resources ?? payload?.resources ?? null,
        decoded,
        decoded_json: undefined,
        raw_json: undefined,
        resources_json: undefined,
    };
}

export function localTcpBridgeApiClient(): ApiClient {
    return {
        id: 0,
        display_name: "local-tcp-bridge",
        player_id: null,
        alliance_id: process.env.STFC_LOCAL_SYNC_ALLIANCE_ID?.trim() || process.env.STFC_ENV_CLIENT_ALLIANCE_ID?.trim() || null,
        can_read_mcp: 1,
        can_write_mcp: 1,
    };
}

function requireAdmin(req: Request, res: Response, next: NextFunction) {
    const adminToken = process.env.STFC_ADMIN_TOKEN?.trim();
    if (!adminToken) {
        res.status(404).json({ error: "Admin API is not enabled" });
        return;
    }

    const token = (req.get("x-admin-token") ?? "").trim();
    if (!token) {
        res.status(401).json({ error: "Admin token required" });
        return;
    }

    if (token !== adminToken) {
        res.status(403).json({ error: "Admin token invalid" });
        return;
    }

    next();
}

function selfRegistrationEnabled() {
    return envFlag("STFC_SELF_REGISTER_ENABLED", true);
}

function clientIp(req: Request) {
    return (
        String(req.headers["cf-connecting-ip"] ?? "").trim() ||
        String(req.headers["x-forwarded-for"] ?? "").split(",")[0]?.trim() ||
        req.socket.remoteAddress ||
        "unknown"
    );
}

function allowSelfRegisterAttempt(req: Request) {
    const now = Date.now();
    const key = clientIp(req);
    const current = selfRegisterAttempts.get(key);
    if (!current || current.resetAt <= now) {
        selfRegisterAttempts.set(key, { count: 1, resetAt: now + 60 * 60 * 1000 });
        return true;
    }

    current.count += 1;
    return current.count <= Number(process.env.STFC_SELF_REGISTER_HOURLY_LIMIT ?? 5);
}

function allowFeedbackAttempt(req: Request) {
    const now = Date.now();
    const key = clientIp(req);
    const current = feedbackAttempts.get(key);
    if (!current || current.resetAt <= now) {
        feedbackAttempts.set(key, { count: 1, resetAt: now + 60 * 60 * 1000 });
        return true;
    }

    current.count += 1;
    return current.count <= Number(process.env.STFC_FEEDBACK_HOURLY_LIMIT ?? 20);
}

function cleanFeedbackText(value: unknown, max: number) {
    return String(value ?? "").replace(/\s+\n/g, "\n").trim().slice(0, max);
}

function cleanFeedbackChoice(value: unknown, allowed: string[], fallback: string) {
    const clean = String(value ?? "").trim().toLowerCase().replace(/[^a-z0-9_-]/g, "_").slice(0, 40);
    return allowed.includes(clean) ? clean : fallback;
}

function compactFeedbackContext(value: unknown) {
    if (!value || typeof value !== "object") return null;
    try {
        const json = JSON.stringify(value);
        return json.length > 5000 ? json.slice(0, 5000) : json;
    } catch {
        return null;
    }
}

function isNewsPayload(body: any) {
    const type = String(body?.type ?? body?.sync_type ?? body?.syncType ?? body?.name ?? "").toLowerCase();
    if (type.includes("game_news") || type === "news") return true;
    if (Array.isArray(body?.news) || Array.isArray(body?.game_news) || Array.isArray(body?.gameNews)) return true;
    if ((body?.title || body?.headline) && (body?.content || body?.body || body?.summary || body?.url)) return true;
    return false;
}

async function publishNewsIfEnabled() {
    if (String(process.env.STFC_NEWS_AUTO_PUBLISH_DISCORD ?? "").toLowerCase() !== "true") {
        return null;
    }
    return publishNewsToDiscord(10);
}

function territoryDiscordWebhookUrl() {
    return (
        process.env.STFC_TERRITORY_DISCORD_WEBHOOK_URL?.trim() ||
        process.env.STFC_DISCORD_WEBHOOK_URL?.trim() ||
        process.env.STFC_NEWS_DISCORD_WEBHOOK_URL?.trim() ||
        ""
    );
}

function normalizeDiscordDeliveryMode(value: unknown, hasWebhook = false) {
    const mode = String(value ?? "").trim().toLowerCase();
    if (mode === "webhook" || mode === "both" || mode === "swatbot") return mode;
    return hasWebhook ? "both" : "swatbot";
}

function cleanDiscordWebhookUrl(value: unknown) {
    const raw = String(value ?? "").trim();
    if (!raw) return null;
    try {
        const url = new URL(raw);
        const host = url.hostname.toLowerCase();
        const allowedHost = host === "discord.com" || host === "discordapp.com" || host === "ptb.discord.com" || host === "canary.discord.com";
        if (url.protocol !== "https:" || !allowedHost || !url.pathname.startsWith("/api/webhooks/")) {
            return { error: "Discord webhook must be a https://discord.com/api/webhooks/... URL." };
        }
        return { url: url.toString() };
    } catch {
        return { error: "Discord webhook URL is not valid." };
    }
}

function cleanDiscordSnowflake(value: unknown) {
    const clean = String(value ?? "").trim();
    return /^\d{12,24}$/.test(clean) ? clean : null;
}

function objectHasTable(name: string) {
    const row = db.prepare(`
        SELECT 1 AS ok
        FROM sqlite_master
        WHERE type = 'table' AND name = ?
        LIMIT 1
    `).get(name) as any;
    return !!row;
}

function discordBindingsForToken(token: string, client?: ApiClient) {
    const cleanToken = token.trim();
    if (!cleanToken || !objectHasTable("tc_discord_bindings")) return [];

    const rows = db.prepare(`
        SELECT guild_id, channel_id, created_by_discord_user_id, stfc_api_base_url,
               enabled, created_at, updated_at
        FROM tc_discord_bindings
        WHERE enabled = 1
          AND stfc_api_key = ?
        ORDER BY datetime(updated_at) DESC
        LIMIT 25
    `).all(cleanToken) as any[];

    if (rows.length || !client?.id || !objectHasTable("stfc_discord_bind_codes")) {
        return rows;
    }

    return db.prepare(`
        SELECT claimed_by_guild_id AS guild_id,
               claimed_by_channel_id AS channel_id,
               claimed_by_user_id AS created_by_discord_user_id,
               NULL AS stfc_api_base_url,
               1 AS enabled,
               created_at,
               claimed_at AS updated_at
        FROM stfc_discord_bind_codes
        WHERE api_client_id = ?
          AND claimed_at IS NOT NULL
          AND claimed_by_guild_id IS NOT NULL
          AND claimed_by_channel_id IS NOT NULL
        ORDER BY datetime(claimed_at) DESC
        LIMIT 25
    `).all(client.id) as any[];
}

function latestDiscordBindingForToken(token: string, client?: ApiClient) {
    return discordBindingsForToken(token, client)[0] ?? null;
}

function clipDiscordText(value: unknown, max = 1800) {
    const text = String(value ?? "").replace(/\s+/g, " ").trim();
    return text.length > max ? `${text.slice(0, max - 3)}...` : text;
}

function normalizeReminderOffsets(value: unknown) {
    const raw = Array.isArray(value) ? value : [1440, 60, 15];
    const offsets = raw
        .map((entry) => Number(entry))
        .filter((entry) => Number.isFinite(entry) && entry >= 0 && entry <= 10080)
        .map((entry) => Math.round(entry));
    return Array.from(new Set(offsets)).sort((a, b) => b - a).slice(0, 8);
}

function parseReminderOffsetsJson(value: unknown) {
    try {
        return normalizeReminderOffsets(JSON.parse(String(value ?? "[]")));
    } catch {
        return [];
    }
}

function reminderScopeWhere(client?: ApiClient) {
    if (!authRequired() || !client?.alliance_id) return { sql: "1 = 1", params: [] as any[] };
    return { sql: "alliance_id = ?", params: [client.alliance_id] };
}

function formatReminderOffset(minutes: number) {
    if (minutes === 0) return "when active";
    if (minutes % 1440 === 0) return `${minutes / 1440}d before`;
    if (minutes % 60 === 0) return `${minutes / 60}h before`;
    return `${minutes}m before`;
}

async function publishTerritoryReminderToDiscord(row: any, activeOffsetMinutes?: number) {
    const webhookUrl = String(row.discord_webhook_url ?? "").trim() || territoryDiscordWebhookUrl();
    if (!webhookUrl) {
        return { ok: false, error: "Discord webhook URL is not configured", published: 0 };
    }

    const startsAt = row.starts_at ? new Date(row.starts_at) : null;
    const offsets = parseReminderOffsetsJson(row.reminder_offsets_json);
    const activeOffsetLabel = activeOffsetMinutes === undefined ? null : formatReminderOffset(activeOffsetMinutes);
    const fields = [
        { name: "Zone", value: `Zone ${row.zone_number}`, inline: true },
        { name: "System", value: clipDiscordText(row.system_name, 256), inline: true },
        row.territory_name ? { name: "Territory", value: clipDiscordText(row.territory_name, 256), inline: true } : null,
        row.territory_type ? { name: "Type", value: clipDiscordText(row.territory_type, 256), inline: true } : null,
        { name: "Window", value: row.local_time_label || (startsAt ? startsAt.toLocaleString() : row.starts_at), inline: false },
        { name: "Reminders", value: offsets.map(formatReminderOffset).join(", ") || "manual", inline: false },
        row.note ? { name: "Notes", value: clipDiscordText(row.note, 900), inline: false } : null,
    ].filter(Boolean);

    const response = await fetch(webhookUrl, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
            content: `TC reminder${activeOffsetLabel ? ` (${activeOffsetLabel})` : ""}: Zone ${row.zone_number} ${row.system_name}`,
            embeds: [{
                title: activeOffsetLabel ? `Territory Capture Reminder - ${activeOffsetLabel}` : "Territory Capture Reminder",
                description: clipDiscordText(row.note, 300) || "Scheduled from the STFC Territory Refresh page.",
                timestamp: startsAt && !Number.isNaN(startsAt.getTime()) ? startsAt.toISOString() : undefined,
                fields,
                footer: { text: row.created_by ? `Created by ${row.created_by}` : "STFC Toolbox" },
            }],
        }),
    });

    if (!response.ok) {
        const body = await response.text().catch(() => "");
        return { ok: false, error: `Discord webhook failed: ${response.status} ${body}`.slice(0, 1000), published: 0 };
    }

    return { ok: true, published: 1 };
}

export async function publishDueTerritoryReminders(limit = 10) {
    const rolledForward = rollForwardWeeklyTerritoryReminders();
    const rows = db.prepare(`
        SELECT
            r.*,
            d.offset_minutes,
            d.due_at
        FROM stfc_territory_reminder_deliveries d
        JOIN stfc_territory_reminders r ON r.reminder_id = d.reminder_id
        WHERE COALESCE(d.webhook_posted_at, NULL) IS NULL
          AND datetime(d.due_at) <= datetime('now')
          AND d.attempts < 5
          AND r.status IN ('scheduled', 'posted')
          AND COALESCE(r.discord_delivery_mode, 'swatbot') IN ('webhook', 'both')
          AND COALESCE(r.discord_webhook_url, ?) <> ''
        ORDER BY datetime(d.due_at) ASC
        LIMIT ?
    `).all(territoryDiscordWebhookUrl(), Math.max(1, Math.min(limit, 50))) as any[];

    let published = 0;
    for (const row of rows) {
        const result = await publishTerritoryReminderToDiscord(row, Number(row.offset_minutes));
        if (result.ok) {
            db.prepare(`
                UPDATE stfc_territory_reminder_deliveries
                SET webhook_posted_at = CURRENT_TIMESTAMP,
                    posted_at = COALESCE(posted_at, CURRENT_TIMESTAMP),
                    attempts = attempts + 1,
                    last_error = NULL,
                    updated_at = CURRENT_TIMESTAMP
                WHERE reminder_id = ? AND offset_minutes = ?
            `).run(row.reminder_id, row.offset_minutes);
            db.prepare(`
                UPDATE stfc_territory_reminders
                SET posted_discord_at = COALESCE(posted_discord_at, CURRENT_TIMESTAMP),
                    updated_at = CURRENT_TIMESTAMP
                WHERE reminder_id = ?
            `).run(row.reminder_id);
            published += 1;
            maybeScheduleNextWeeklyReminder(Number(row.reminder_id));
        } else {
            db.prepare(`
                UPDATE stfc_territory_reminder_deliveries
                SET attempts = attempts + 1,
                    last_error = ?,
                    updated_at = CURRENT_TIMESTAMP
                WHERE reminder_id = ? AND offset_minutes = ?
            `).run(result.error ?? "Discord publish failed", row.reminder_id, row.offset_minutes);
            db.prepare(`
                UPDATE stfc_territory_reminders
                SET last_error = ?, updated_at = CURRENT_TIMESTAMP
                WHERE reminder_id = ?
            `).run(result.error ?? "Discord publish failed", row.reminder_id);
        }
    }

    return { ok: true, checked: rows.length, published, rolled_forward: rolledForward };
}

function maybeScheduleNextWeeklyReminder(reminderId: number) {
    const row = db.prepare(`
        SELECT COUNT(1) AS pending
        FROM stfc_territory_reminder_deliveries d
        JOIN stfc_territory_reminders r ON r.reminder_id = d.reminder_id
        WHERE d.reminder_id = ?
          AND (
            (
              COALESCE(r.discord_delivery_mode, 'swatbot') IN ('swatbot', 'both')
              AND COALESCE(d.swatbot_posted_at, d.posted_at) IS NULL
            )
            OR (
              COALESCE(r.discord_delivery_mode, 'swatbot') IN ('webhook', 'both')
              AND d.webhook_posted_at IS NULL
              AND COALESCE(r.discord_webhook_url, ?) <> ''
            )
          )
    `).get(reminderId, territoryDiscordWebhookUrl()) as { pending: number } | undefined;

    if ((row?.pending ?? 0) === 0) scheduleNextWeeklyReminder(reminderId);
}

function scheduleNextWeeklyReminder(reminderId: number) {
    const reminder = db.prepare(`
        SELECT
            reminder_id,
            starts_at,
            reminder_offsets_json,
            recurrence,
            recurrence_interval_days
        FROM stfc_territory_reminders
        WHERE reminder_id = ?
    `).get(reminderId) as any;

    if (!reminder) return;

    if (reminder.recurrence !== "weekly") return;

    const intervalDays =
        Number(reminder.recurrence_interval_days) || 7;

    const offsets =
        parseReminderOffsetsJson(
            reminder.reminder_offsets_json
        );
    const currentStart = new Date(reminder.starts_at);
    const intervalMs = intervalDays * 24 * 60 * 60 * 1000;
    const now = Date.now();
    const latestOffsetMs = Math.max(0, ...offsets) * 60_000;
    let nextStart = new Date(currentStart.getTime() + intervalMs);

    // Jump straight to the next useful weekly window. This prevents old
    // completed reminders from replaying every missed week after downtime.
    while (nextStart.getTime() - latestOffsetMs <= now) {
        nextStart = new Date(nextStart.getTime() + intervalMs);
    }

    const tx = db.transaction(() => {
        db.prepare(`
            UPDATE stfc_territory_reminders
            SET starts_at = ?,
                posted_discord_at = NULL,
                status = 'scheduled',
                updated_at = CURRENT_TIMESTAMP
            WHERE reminder_id = ?
        `).run(
            nextStart.toISOString(),
            reminderId
        );

        db.prepare(`
            DELETE FROM stfc_territory_reminder_deliveries
            WHERE reminder_id = ?
        `).run(reminderId);

        const insert = db.prepare(`
            INSERT INTO stfc_territory_reminder_deliveries (
                reminder_id,
                offset_minutes,
                due_at
            )
            VALUES (?, ?, ?)
        `);

        for (const offset of offsets) {
            const dueAt = new Date(
                nextStart.getTime() -
                offset * 60_000
            );

            insert.run(
                reminderId,
                offset,
                dueAt.toISOString()
            );
        }
    });

    tx();
}

function rollForwardWeeklyTerritoryReminders(limit = 100) {
    const rows = db.prepare(`
        SELECT r.reminder_id
        FROM stfc_territory_reminders r
        WHERE r.recurrence = 'weekly'
          AND r.status IN ('scheduled', 'posted')
          AND (
            datetime(r.starts_at) < datetime('now', '-2 hours')
            OR NOT EXISTS (
              SELECT 1
              FROM stfc_territory_reminder_deliveries d
              WHERE d.reminder_id = r.reminder_id
                AND (
                  (
                    COALESCE(r.discord_delivery_mode, 'swatbot') IN ('swatbot', 'both')
                    AND COALESCE(d.swatbot_posted_at, d.posted_at) IS NULL
                  )
                  OR (
                    COALESCE(r.discord_delivery_mode, 'swatbot') IN ('webhook', 'both')
                    AND d.webhook_posted_at IS NULL
                    AND COALESCE(r.discord_webhook_url, ?) <> ''
                  )
                )
            )
          )
        ORDER BY datetime(r.starts_at) ASC
        LIMIT ?
    `).all(territoryDiscordWebhookUrl(), Math.max(1, Math.min(limit, 500))) as Array<{ reminder_id: number }>;

    for (const row of rows) {
        scheduleNextWeeklyReminder(Number(row.reminder_id));
    }

    return rows.length;
}

export async function ingestPayload(body: any, client?: ApiClient) {
    if (String(body?.type ?? "").toLowerCase() === "game_chat_message") {
        const gameChatClient = client ?? apiClientForToken(payloadSyncToken(body));
        if (authRequired() && !gameChatClient) {
            return {
                ok: false,
                type: "game_chat",
                ignored: true,
                reason: payloadSyncToken(body) ? "invalid_sync_token" : "missing_sync_token",
                game_chat_replies: [],
            };
        }

        return await handleGameChatMessage(body, gameChatClient);
    }

    const bodyType = String(body?.type ?? "").toLowerCase();
    if (bodyType === "officer_preset_update_status" || bodyType === "officer_preset_update_request") {
        return saveModPresetAck(body);
    }

    if (isNewsPayload(body)) {
        const source = String(body?.source ?? body?.type ?? "game_news_sync").trim() || "game_news_sync";
        const items = normalizeNewsPayload(body, source);
        if (!items.length) {
            return { ok: false, error: "News payload did not contain a usable title/content item" };
        }
        const result = await ingestionWrites.run(() => saveNewsItems(items), Buffer.byteLength(JSON.stringify(body)));
        const discord = await publishNewsIfEnabled();
        return { ok: true, type: "news", ...result, discord };
    }

    if (isQuickScanPayload(body)) {
        const source = String(body?.source ?? body?.type ?? "quick_scan").trim() || "quick_scan";
        const scans = normalizeQuickScanPayload(body, source);
        if (!scans.length) {
            return { ok: false, error: "Quick scan payload did not contain usable scan data" };
        }
        const result = await ingestionWrites.run(() => saveQuickScans(scans), Buffer.byteLength(JSON.stringify(body)));
        console.log(`[quick-scan] saved=${result.saved} received=${result.received} source=${source}`);
        return { ok: true, type: "quick_scan", ...result };
    }

    if (isTerritorySlotsPayload(body)) {
        const source = String(body?.source ?? body?.type ?? body?.endpoint ?? "territory_slots").trim() || "territory_slots";
        const slots = normalizeTerritorySlotsPayload(body, source);
        if (!slots.length) {
            return { ok: false, error: "Territory slots payload did not contain usable slot data" };
        }
        const result = await ingestionWrites.run(() => saveTerritorySlots(slots), Buffer.byteLength(JSON.stringify(body)));
        return { ok: true, type: "territory_slots", ...result };
    }

    if (isAllianceEventScoresPayload(body)) {
        const source = String(body?.source ?? body?.type ?? body?.endpoint ?? "alliance_event_scores").trim() || "alliance_event_scores";
        const snapshots = normalizeAllianceEventScoresPayload(body, source);
        if (!snapshots.length) {
            return { ok: false, error: "Alliance event score payload did not contain usable player scores" };
        }
        const result = await ingestionWrites.run(() => saveAllianceEventScoreSnapshots(snapshots), Buffer.byteLength(JSON.stringify(body)));
        return { ok: true, type: "alliance_event_scores", ...result };
    }

    if (isTcZeroNodeObservation(body)) {
        return ingestTcZeroNodeObservation(body);
    }

    const rawData = JSON.stringify(body);
    const stmt = db.prepare(`
    INSERT INTO stfc_events (
        raw_json,
        timestamp,
        type,
        uploader_api_client_id,
        uploader_player_id,
        uploader_alliance_id
    )
    VALUES (?, ?, ?, ?, ?, ?)
`);

    const rawType = String(
        body?.type ??
        body?.event_type ??
        body?.eventType ??
        "generic"
    ).trim();

    const result = await ingestionWrites.run(() => stmt.run(
        rawData,
        new Date().toISOString(),
        rawType || "generic",
        client?.id && client.id > 0
            ? client.id
            : null,
        client?.player_id ?? null,
        client?.alliance_id ?? null
    ), Buffer.byteLength(rawData));

    const id = Number(result.lastInsertRowid);

    return {
        ok: true,
        type: rawType || "generic",
        id,
        parsed: false,
    };


    
}

async function ingestRequestBody(body: any, client?: ApiClient) {
    const payloads = Array.isArray(body) ? body : [body];
    const results: Awaited<ReturnType<typeof ingestPayload>>[] = [];

    for (const payload of payloads) {
        results.push(await ingestPayload(payload, client));
    }

    return {
        ok: results.every((result) => result.ok),
        count: results.length,
        results,
    };
}

function jsonOrNull(value: unknown) {
    if (value === undefined || value === null) return null;
    return JSON.stringify(value);
}

function asArray(value: unknown) {
    return Array.isArray(value) ? value : [];
}

function safeJsonArray(value: unknown) {
    if (Array.isArray(value)) return value;
    if (typeof value !== "string" || !value.trim()) return [];
    try {
        const parsed = JSON.parse(value);
        return Array.isArray(parsed) ? parsed : [];
    } catch {
        return [];
    }
}

function textOrNull(value: unknown) {
    if (value === undefined || value === null || value === "") return null;
    return String(value);
}

function numberOrNull(value: unknown) {
    const number = Number(value);
    return Number.isFinite(number) ? number : null;
}

function boolInt(value: unknown) {
    if (value === undefined || value === null) return null;
    return value ? 1 : 0;
}

function gameChatCommandPrefixes() {
    return (process.env.STFC_GAME_CHAT_COMMAND_PREFIXES ?? "!ai,!swat,!stfc,!battle,!crew,!officer,!hostile,!help")
        .split(",")
        .map((prefix) => prefix.trim())
        .filter(Boolean);
}

function gameChatReplyOnBridgeError() {
    return envFlag("STFC_GAME_CHAT_REPLY_ON_ERROR", false);
}

function isLikelyBackendGameChatEcho(text: string) {
    const normalized = text.trim().toLowerCase();
    return (
        normalized.startsWith("swatbot ") ||
        normalized.startsWith("swatbot:") ||
        normalized.startsWith("[swat]") ||
        normalized.startsWith("tc reminder:") ||
        normalized.startsWith("territory reminder:") ||
        normalized.startsWith("alliance reminder:")
    );
}

function formatGameChatBotAnswer(value: string) {
    const maxLen = Math.max(120, Math.min(Number(process.env.STFC_GAME_CHAT_BOT_REPLY_MAX_LEN ?? 320), 420));
    const cleaned = value
        .replace(/[\r\n\t]+/g, " ")
        .replace(/\*\*/g, "")
        .replace(/[`*_~]+/g, "")
        .replace(/\s+/g, " ")
        .trim();

    if (!cleaned) return "STFC AI Assist did not return an answer.";
    return cleaned.length <= maxLen ? cleaned : `${cleaned.slice(0, Math.max(0, maxLen - 3)).trimEnd()}...`;
}

function normalizeSwatBotAskUrl(value: string) {
    const trimmed = value.trim();
    if (!trimmed) return "http://127.0.0.1:8091/stfc/ask";

    try {
        const url = new URL(trimmed);
        const path = url.pathname.replace(/\/+$/, "");
        if (!path || path === "") {
            url.pathname = "/stfc/ask";
        } else if (path !== "/stfc/ask") {
            url.pathname = `${path}/stfc/ask`.replace(/\/+/g, "/");
        }
        return url.toString();
    } catch {
        return trimmed.endsWith("/stfc/ask") ? trimmed : `${trimmed.replace(/\/+$/, "")}/stfc/ask`;
    }
}

function normalizeGameChatMessage(body: any) {
    const payload = body?.payload && typeof body.payload === "object" ? body.payload : body ?? {};
    const channelId = textOrNull(payload.channel_id ?? payload.channelId ?? payload.ChannelID);
    const explicitAlliance = payload.is_alliance ?? payload.isAlliance ?? payload.IsAlliance;
    const isAlliance = explicitAlliance === undefined || explicitAlliance === null
        ? Boolean(channelId && /^aie_/i.test(channelId))
        : Boolean(explicitAlliance);

    return {
        message_id: textOrNull(payload.message_id ?? payload.messageId),
        sender_id: textOrNull(payload.sender_id ?? payload.senderId),
        sender_name: textOrNull(payload.sender_name ?? payload.senderName),
        channel_id: channelId,
        text: textOrNull(payload.text ?? payload.raw_text ?? payload.rawText),
        is_alliance: isAlliance,
        captured_at: textOrNull(payload.captured_at ?? body?.captured_at ?? body?.capturedAt) ?? new Date().toISOString(),
    };
}

function gameChatDedupeKey(chat: ReturnType<typeof normalizeGameChatMessage>) {
    if (chat.message_id) return `id:${chat.message_id}`;
    const capturedBucket = Math.floor(new Date(chat.captured_at).getTime() / 2000);
    return [
        "body",
        chat.channel_id ?? "",
        chat.sender_id ?? chat.sender_name ?? "",
        chat.text ?? "",
        Number.isFinite(capturedBucket) ? capturedBucket : "",
    ].join("|");
}

function isDuplicateGameChat(chat: ReturnType<typeof normalizeGameChatMessage>) {
    const now = Date.now();
    for (const [key, seenAt] of Array.from(recentGameChatMessages.entries())) {
        if (now - seenAt > 30_000) {
            recentGameChatMessages.delete(key);
        }
    }

    const key = gameChatDedupeKey(chat);
    if (recentGameChatMessages.has(key)) {
        return true;
    }

    recentGameChatMessages.set(key, now);
    return false;
}

function saveModPresetAck(body: any) {
    const payload = body?.payload && typeof body.payload === "object" ? body.payload : body ?? {};
    const requestId = textOrNull(payload.request_id ?? payload.requestId);
    const presetName = String(payload.preset_name ?? payload.name ?? "MPC Slot 1").slice(0, 80) || "MPC Slot 1";
    const slotOrder = numberOrNull(payload.slot_order ?? payload.slotOrder) ?? 1;
    const officerIds = asArray(payload.officer_ids ?? payload?.crew?.officer_ids)
        .map((id) => Number(id))
        .filter((id) => Number.isFinite(id) && id > 0);
    const ok = payload.ok !== false;
    const status = ok ? String(payload.status ?? "received") : "rejected";
    const reason = textOrNull(payload.reason ?? payload.error);

    if (!requestId) {
        return { ok: false, type: "officer_preset_update_status", reason: "missing_request_id" };
    }

    db.prepare(`
        INSERT INTO stfc_mod_preset_requests (
            request_id, slot_order, preset_name, officer_ids_json, payload_json,
            status, mod_ok, mod_reason, sent_at, acknowledged_at, updated_at
        )
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)
        ON CONFLICT(request_id) DO UPDATE SET
            slot_order = excluded.slot_order,
            preset_name = excluded.preset_name,
            officer_ids_json = excluded.officer_ids_json,
            payload_json = excluded.payload_json,
            status = excluded.status,
            mod_ok = excluded.mod_ok,
            mod_reason = excluded.mod_reason,
            acknowledged_at = CURRENT_TIMESTAMP,
            updated_at = CURRENT_TIMESTAMP
    `).run(
        requestId,
        slotOrder,
        presetName,
        JSON.stringify(officerIds),
        JSON.stringify(payload),
        status,
        ok ? 1 : 0,
        reason,
    );

    return {
        ok: true,
        type: "officer_preset_update_status",
        request_id: requestId,
        status,
        mod_ok: ok,
    };
}

async function askSwatBotFromGameChat(question: string, chat: ReturnType<typeof normalizeGameChatMessage>) {
    const bridgeUrl = normalizeSwatBotAskUrl(
        process.env.STFC_GAME_CHAT_SWATBOT_URL ??
        process.env.STFC_SWATBOT_URL ??
        process.env.WEBSITE_AI_BRIDGE_URL ??
        "http://127.0.0.1:8091/stfc/ask"
    );
    const token =
        process.env.STFC_GAME_CHAT_SWATBOT_TOKEN ??
        process.env.STFC_SWATBOT_TOKEN ??
        process.env.WEBSITE_AI_BRIDGE_TOKEN;

    console.log(
        `[game-chat] sending command to STFC AI Assist url=${bridgeUrl} token=${token ? "yes" : "no"} sender=${chat.sender_name ?? "(unknown)"} question=${question.slice(0, 120)}`
    );

    const response = await fetch(bridgeUrl, {
        method: "POST",
        headers: {
            "content-type": "application/json",
            ...(token ? { authorization: `Bearer ${token}` } : {}),
        },
        body: JSON.stringify({
            question,
            context: {
                source: "stfc_game_alliance_chat",
                sender_name: chat.sender_name,
                sender_id: chat.sender_id,
                channel_id: chat.channel_id,
                message_id: chat.message_id,
                captured_at: chat.captured_at,
            },
        }),
    });

    const text = await response.text();
    if (!response.ok) {
        throw new Error(`SwatBot bridge returned ${response.status}: ${text.slice(0, 300)}`);
    }

    const json = JSON.parse(text);
    const answer = String(json?.answer ?? json?.text ?? "").trim();
    return formatGameChatBotAnswer(answer);
}

function saveGameChatDebug(
    chat: ReturnType<typeof normalizeGameChatMessage>,
    details: {
        command_prefix?: string | null;
        handled?: boolean;
        ignored_reason?: string | null;
        reply_count?: number;
        answer_preview?: string | null;
        error?: string | null;
    } = {},
) {
    try {
        db.prepare(`
            INSERT INTO stfc_game_chat_messages (
                message_id, sender_id, sender_name, channel_id, text, is_alliance,
                command_prefix, handled, ignored_reason, reply_count, answer_preview, error, captured_at
            )
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        `).run(
            chat.message_id,
            chat.sender_id,
            chat.sender_name,
            chat.channel_id,
            chat.text,
            chat.is_alliance ? 1 : 0,
            details.command_prefix ?? null,
            details.handled ? 1 : 0,
            details.ignored_reason ?? null,
            details.reply_count ?? 0,
            details.answer_preview ? details.answer_preview.slice(0, 500) : null,
            details.error ?? null,
            chat.captured_at,
        );
    } catch (error) {
        console.warn("Could not save game chat debug row:", error);
    }
}

async function handleGameChatMessage(body: any, client?: ApiClient) {
    const chat = normalizeGameChatMessage(body);
    if (!chat.is_alliance || !chat.text) {
        saveGameChatDebug(chat, { ignored_reason: "not_alliance_or_empty" });
        return { ok: true, type: "game_chat", ignored: true, reason: "not_alliance_or_empty" };
    }

    if (isDuplicateGameChat(chat)) {
        return { ok: true, type: "game_chat", ignored: true, reason: "duplicate_capture" };
    }

    const text = chat.text.trim();
    if (isLikelyBackendGameChatEcho(text)) {
        saveGameChatDebug(chat, { ignored_reason: "backend_echo" });
        return { ok: true, type: "game_chat", ignored: true, reason: "backend_echo" };
    }

    const prefix = gameChatCommandPrefixes().find((candidate) => text.toLowerCase().startsWith(candidate.toLowerCase()));
    if (!prefix) {
        saveGameChatDebug(chat, { ignored_reason: "not_command" });
        return { ok: true, type: "game_chat", ignored: true, reason: "not_command" };
    }

    console.log(`[game-chat] command received prefix=${prefix} sender=${chat.sender_name ?? "(unknown)"} client=${client?.display_name ?? "unscoped"} text=${text.slice(0, 180)}`);

    let question = text.slice(prefix.length).trim();
    if (!question && ["!help", "!ai", "!swat", "!stfc", "!battle", "!crew", "!officer", "!hostile"].includes(prefix.toLowerCase())) {
        saveGameChatDebug(chat, { command_prefix: prefix, handled: true, reply_count: 1 });
        return {
            ok: true,
            type: "game_chat",
            command: prefix,
            channel_id: chat.channel_id,
            game_chat_replies: [
                "STFC AI Assist game chat commands: !ai <question>, !stfc <question>, !battle <player/event>, !crew <ship/hostile>, !officer <name/context>, !hostile <name/level>. Add a player name or battle number for better answers.",
            ],
        };
    }

    if (!question) {
        question = text;
    } else if (["!battle", "!crew", "!officer", "!hostile"].includes(prefix.toLowerCase())) {
        question = `${prefix.slice(1)} ${question}`;
    }

    try {
        const answer = await askSwatBotFromGameChat(question, chat);
        console.log(`[game-chat] STFC AI Assist answered sender=${chat.sender_name ?? "(unknown)"} answer=${answer.slice(0, 180)}`);
        saveGameChatDebug(chat, { command_prefix: prefix, handled: true, reply_count: 1, answer_preview: answer });
        return {
            ok: true,
            type: "game_chat",
            command: prefix,
            channel_id: chat.channel_id,
            game_chat_replies: [answer],
        };
    } catch (error) {
        const errorText = error instanceof Error ? error.message : String(error);
        console.warn(`[game-chat] STFC AI Assist bridge failed sender=${chat.sender_name ?? "(unknown)"} error=${errorText}`);
        const replyOnError = gameChatReplyOnBridgeError();
        saveGameChatDebug(chat, {
            command_prefix: prefix,
            handled: true,
            reply_count: replyOnError ? 1 : 0,
            answer_preview: "STFC AI Assist bridge is not reachable from the local sync service.",
            error: errorText,
        });
        if (!replyOnError) {
            console.warn("[game-chat] suppressed in-game bridge failure reply; set STFC_GAME_CHAT_REPLY_ON_ERROR=true to post failures to alliance chat");
        }
        return {
            ok: false,
            type: "game_chat",
            command: prefix,
            channel_id: chat.channel_id,
            error: errorText,
            game_chat_replies: replyOnError ? ["STFC AI Assist bridge is not reachable from the local sync service."] : [],
        };
    }
}

function savePlayerProfileSnapshot(body: any, client?: ApiClient) {
    const profile = body?.profile && typeof body.profile === "object" ? body.profile : body ?? {};
    const snapshotId = String(body?.snapshot_id ?? body?.snapshotId ?? randomBytes(16).toString("hex"));
    const capturedAt = String(body?.captured_at ?? body?.capturedAt ?? new Date().toISOString());
    const playerName = textOrNull(profile.player_name ?? profile.playerName ?? profile.name ?? client?.display_name);
    const playerId = textOrNull(profile.player_id ?? profile.playerId ?? client?.player_id);
    const allianceId = textOrNull(profile.alliance_id ?? profile.allianceId ?? client?.alliance_id);
    const source = String(body?.source ?? profile.source ?? "manual").slice(0, 80);
    const confidence = numberOrNull(body?.confidence ?? profile.confidence) ?? 0.5;

    const ships = asArray(body?.ships ?? profile.ships).slice(0, 300);
    const officers = asArray(body?.officers ?? profile.officers).slice(0, 1200);
    const research = asArray(body?.research ?? profile.research).slice(0, 5000);
    const buildings = asArray(body?.buildings ?? profile.buildings).slice(0, 1000);
    const modifiers = asArray(body?.modifiers ?? profile.modifiers).slice(0, 5000);

    const save = db.transaction(() => {
        db.prepare(`
            INSERT OR REPLACE INTO stfc_player_profile_snapshots (
                snapshot_id, api_client_id, player_id, player_name, alliance_id,
                ops_level, player_level, power, faction_json, source, confidence, raw_json, captured_at
            )
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        `).run(
            snapshotId,
            client?.id ?? null,
            playerId,
            playerName,
            allianceId,
            numberOrNull(profile.ops_level ?? profile.opsLevel ?? profile.ops),
            numberOrNull(profile.player_level ?? profile.playerLevel ?? profile.level),
            numberOrNull(profile.power ?? profile.strength),
            jsonOrNull(profile.factions ?? profile.faction ?? profile.reputation),
            source,
            confidence,
            jsonOrNull(body),
            capturedAt,
        );

        const insertShip = db.prepare(`
            INSERT OR REPLACE INTO stfc_player_ship_snapshots (
                snapshot_id, ship_key, player_id, player_name, hull_id, ship_name,
                ship_level, tier, strength, dock_slot, is_active, components_json,
                refits_json, forbidden_tech_json, chaos_tech_json, projectile_json,
                artifacts_json, research_modifiers_json, raw_json, captured_at
            )
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        `);
        ships.forEach((ship: any, index) => {
            const shipName = textOrNull(ship?.ship_name ?? ship?.shipName ?? ship?.name);
            const hullId = textOrNull(ship?.hull_id ?? ship?.hullId);
            const key = textOrNull(ship?.ship_key ?? ship?.shipKey ?? ship?.id) ?? `${shipName ?? hullId ?? "ship"}-${index}`;
            insertShip.run(
                snapshotId,
                key,
                playerId,
                playerName,
                hullId,
                shipName,
                numberOrNull(ship?.ship_level ?? ship?.shipLevel ?? ship?.level),
                numberOrNull(ship?.tier),
                numberOrNull(ship?.strength ?? ship?.power),
                numberOrNull(ship?.dock_slot ?? ship?.dockSlot),
                boolInt(ship?.is_active ?? ship?.isActive),
                jsonOrNull(ship?.components),
                jsonOrNull(ship?.refits),
                jsonOrNull(
                    ship?.forbidden_tech
                    ?? ship?.forbiddenTech
                    ?? ship?.forbidden_techs
                    ?? ship?.forbiddenTechs
                    ?? ship?.forbidden_tech_items
                    ?? ship?.forbiddenTechItems
                    ?? ship?.forbidden_tech_loadout
                    ?? ship?.forbiddenTechLoadout
                ),
                jsonOrNull(
                    ship?.chaos_tech
                    ?? ship?.chaosTech
                    ?? ship?.chaos_techs
                    ?? ship?.chaosTechs
                    ?? ship?.chaos_tech_items
                    ?? ship?.chaosTechItems
                    ?? ship?.chaos_tech_loadout
                    ?? ship?.chaosTechLoadout
                    ?? ship?.ct
                    ?? ship?.ct_items
                    ?? ship?.ctItems
                    ?? ship?.chaosTechItem
                    ?? ship?.chaos_tech_item
                ),
                jsonOrNull(ship?.projectile ?? ship?.projectile_item ?? ship?.projectileItem),
                jsonOrNull(ship?.artifacts),
                jsonOrNull(ship?.research_modifiers ?? ship?.researchModifiers),
                jsonOrNull(ship),
                capturedAt,
            );
        });

        const insertOfficer = db.prepare(`
            INSERT OR REPLACE INTO stfc_player_officer_snapshots (
                snapshot_id, officer_id, officer_name, player_id, player_name,
                officer_level, officer_rank, shards, is_unlocked, raw_json, captured_at
            )
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        `);
        officers.forEach((officer: any) => {
            const name = textOrNull(officer?.officer_name ?? officer?.officerName ?? officer?.name);
            if (!name) return;
            insertOfficer.run(
                snapshotId,
                numberOrNull(officer?.officer_id ?? officer?.officerId ?? officer?.id),
                name,
                playerId,
                playerName,
                numberOrNull(officer?.officer_level ?? officer?.officerLevel ?? officer?.level),
                numberOrNull(officer?.officer_rank ?? officer?.officerRank ?? officer?.rank),
                numberOrNull(officer?.shards),
                boolInt(officer?.is_unlocked ?? officer?.isUnlocked ?? officer?.unlocked),
                jsonOrNull(officer),
                capturedAt,
            );
        });

        const insertResearch = db.prepare(`
            INSERT OR REPLACE INTO stfc_player_research_snapshots (
                snapshot_id, research_id, research_name, category, research_level,
                value, applies_to, raw_json, captured_at
            )
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
        `);
        research.forEach((entry: any) => {
            const name = textOrNull(entry?.research_name ?? entry?.researchName ?? entry?.name);
            if (!name) return;
            insertResearch.run(
                snapshotId,
                textOrNull(entry?.research_id ?? entry?.researchId ?? entry?.id),
                name,
                textOrNull(entry?.category),
                numberOrNull(entry?.research_level ?? entry?.researchLevel ?? entry?.level),
                numberOrNull(entry?.value),
                textOrNull(entry?.applies_to ?? entry?.appliesTo),
                jsonOrNull(entry),
                capturedAt,
            );
        });

        const insertBuilding = db.prepare(`
            INSERT OR REPLACE INTO stfc_player_building_snapshots (
                snapshot_id, building_id, building_name, building_level,
                station_area, value, raw_json, captured_at
            )
            VALUES (?, ?, ?, ?, ?, ?, ?, ?)
        `);
        buildings.forEach((entry: any) => {
            const name = textOrNull(entry?.building_name ?? entry?.buildingName ?? entry?.name);
            if (!name) return;
            insertBuilding.run(
                snapshotId,
                textOrNull(entry?.building_id ?? entry?.buildingId ?? entry?.id),
                name,
                numberOrNull(entry?.building_level ?? entry?.buildingLevel ?? entry?.level),
                textOrNull(entry?.station_area ?? entry?.stationArea ?? entry?.area),
                numberOrNull(entry?.value),
                jsonOrNull(entry),
                capturedAt,
            );
        });

        const insertModifier = db.prepare(`
            INSERT OR REPLACE INTO stfc_player_modifier_snapshots (
                snapshot_id, modifier_key, modifier_id, modifier_name, modifier_type,
                source_type, source_name, applies_to, value, value_type, raw_json, captured_at
            )
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        `);
        modifiers.forEach((entry: any, index) => {
            const name = textOrNull(entry?.modifier_name ?? entry?.modifierName ?? entry?.name);
            if (!name) return;
            const sourceName = textOrNull(entry?.source_name ?? entry?.sourceName);
            const key = textOrNull(entry?.modifier_key ?? entry?.modifierKey ?? entry?.id) ?? `${name}|${sourceName ?? ""}|${index}`;
            insertModifier.run(
                snapshotId,
                key,
                textOrNull(entry?.modifier_id ?? entry?.modifierId ?? entry?.id),
                name,
                textOrNull(entry?.modifier_type ?? entry?.modifierType ?? entry?.type),
                textOrNull(entry?.source_type ?? entry?.sourceType),
                sourceName,
                textOrNull(entry?.applies_to ?? entry?.appliesTo),
                numberOrNull(entry?.value),
                textOrNull(entry?.value_type ?? entry?.valueType),
                jsonOrNull(entry),
                capturedAt,
            );
        });
    });

    save();
    return {
        snapshot_id: snapshotId,
        player_id: playerId,
        player_name: playerName,
        counts: {
            ships: ships.length,
            officers: officers.length,
            research: research.length,
            buildings: buildings.length,
            modifiers: modifiers.length,
        },
    };
}

async function saveRawBattlePayloads(body: any, client?: ApiClient) {
    const payloads = (Array.isArray(body) ? body : [body]).filter((payload) => payload !== undefined && payload !== null);
    if (!payloads.length) {
        return { ok: false, accepted: false, count: 0, ids: [], error: "No payloads supplied" };
    }

    const insert = db.prepare(`
        INSERT OR IGNORE INTO stfc_events (
            type, timestamp, battle_id, attacker, defender, raw_json,
            source, uploader_api_client_id, uploader_player_id, uploader_alliance_id, client_version
        )
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);

    const saved = await ingestionWrites.run(() => {
        const ids: number[] = [];
        let duplicates = 0;
        for (const originalPayload of payloads) {
            const payload = normalizeBattlePayload(originalPayload);
            if (!payload) throw new Error("Battle payload does not contain a supported battle log array");
            const journal = payload.journal;
            const result = insert.run(
                textOrNull(payload?.type ?? payload?.sync_type ?? "battlelog"),
                new Date().toISOString(),
                textOrNull(journal?.battle_id ?? journal?.id ?? payload?.battle_id),
                textOrNull(journal?.attacker?.name ?? journal?.initiator_id ?? payload?.attacker),
                textOrNull(journal?.defender?.name ?? journal?.target_id ?? payload?.defender),
                JSON.stringify(payload),
                textOrNull(payload?.source ?? "alliance_submit"),
                client?.id && client.id > 0 ? client.id : null,
                client?.player_id ?? null,
                client?.alliance_id ?? null,
                textOrNull(payload?.client_version ?? payload?.version),
            );
            if (result.changes > 0) {
                ids.push(Number(result.lastInsertRowid));
            } else {
                duplicates += 1;
            }
        }
        return { ids, duplicates };
    }, Buffer.byteLength(JSON.stringify(payloads)));

    if (saved.ids.length) queueParseCatchup(250, saved.ids);

    return {
        ok: true,
        accepted: true,
        count: saved.ids.length,
        duplicates: saved.duplicates,
        ids: saved.ids.slice(0, 25),
        truncated_ids: saved.ids.length > 25,
        parse: "queued",
    };
}

function isBattlePayload(payload: any) {
    return normalizeBattlePayload(payload) !== null;
}

async function submitPayloads(body: any, client?: ApiClient) {
    const payloads = (Array.isArray(body) ? body : [body]).filter((payload) => payload !== undefined && payload !== null);
    if (!payloads.length) {
        return { ok: false, accepted: false, count: 0, ids: [], error: "No payloads supplied" };
    }

    const battlePayloads = payloads.filter(isBattlePayload);
    const otherPayloads = payloads.filter((payload) => !isBattlePayload(payload));

    const results: any[] = [];
    if (battlePayloads.length) {
        results.push({ type: "battlelog", ...await saveRawBattlePayloads(battlePayloads, client) });
    }

    for (const payload of otherPayloads) {
        if (payload?.journal || payload?.data?.journal || /^(battlelog|battle|battles)$/i.test(String(payload?.type ?? ""))) {
            results.push({
                ok: false, accepted: false, type: "battlelog",
                error: "Battle upload does not contain a supported battle_log array",
            });
            continue;
        }
        if (isQuickScanPayload(payload)) {
            const gate = quickScanAccess(client);

            if (!gate.ok) {
                results.push({
                    ok: false,
                    type: "quick_scan",
                    error: gate.error,
                    settings: gate.settings
                });

                continue;
            }

            results.push(
                await ingestPayload(payload, client)
            );

            continue;
        }

        results.push({
            ok: true,
            accepted: false,
            ignored: true,
            type: String(payload?.type ?? "unknown"),
            reason: "non_battle_sync_payload"
        });
    }

    return summarizeSubmitResults(results);
}

function csvImportHash(fileName: string, text: string) {
    return createHash("sha256").update(`stfc-csv:${fileName}:${text}`).digest("hex");
}

function saveCsvBattleImport(fileName: string, text: string, client?: ApiClient) {
    const parsed = parseBattleCsv(text, fileName);
    const importHash = csvImportHash(fileName, text);
    const result = db.prepare(`
        INSERT OR IGNORE INTO stfc_csv_battle_imports (
            import_hash,
            file_name,
            player_name,
            target_name,
            ship_name,
            ship_level,
            outcome,
            captain,
            bridge_officers,
            below_deck_officers,
            rounds,
            attacks,
            damage_dealt,
            damage_taken,
            crit_rate,
            officer_triggers,
            score,
            parsed_json,
            raw_csv,
            uploader_player_id,
            uploader_alliance_id
        ) VALUES (
            @import_hash,
            @file_name,
            @player_name,
            @target_name,
            @ship_name,
            @ship_level,
            @outcome,
            @captain,
            @bridge_officers,
            @below_deck_officers,
            @rounds,
            @attacks,
            @damage_dealt,
            @damage_taken,
            @crit_rate,
            @officer_triggers,
            @score,
            @parsed_json,
            @raw_csv,
            @uploader_player_id,
            @uploader_alliance_id
        )
    `).run({
        import_hash: importHash,
        file_name: parsed.file_name,
        player_name: parsed.player_name,
        target_name: parsed.target_name,
        ship_name: parsed.ship_name,
        ship_level: parsed.ship_level,
        outcome: parsed.outcome,
        captain: parsed.captain,
        bridge_officers: parsed.bridge_officers,
        below_deck_officers: parsed.below_deck_officers,
        rounds: parsed.rounds,
        attacks: parsed.attacks,
        damage_dealt: parsed.damage_dealt,
        damage_taken: parsed.damage_taken,
        crit_rate: parsed.crit_rate,
        officer_triggers: parsed.officer_triggers,
        score: parsed.score,
        parsed_json: JSON.stringify(parsed.parsed_json),
        raw_csv: text,
        uploader_player_id: client?.player_id ?? null,
        uploader_alliance_id: client?.alliance_id ?? null,
    });

    const row = db.prepare(`
        SELECT *
        FROM stfc_csv_battle_imports
        WHERE import_hash = ?
    `).get(importHash) as any;

    return {
        ok: true,
        inserted: result.changes > 0,
        duplicate: result.changes === 0,
        battle: csvImportRow(row),
    };
}

function csvImportRow(row: any) {
    return {
        import_id: row.import_id,
        file_name: row.file_name,
        player_name: row.player_name,
        target_name: row.target_name,
        ship_name: row.ship_name,
        ship_level: row.ship_level,
        outcome: row.outcome,
        captain: row.captain,
        bridge_officers: row.bridge_officers,
        below_deck_officers: row.below_deck_officers,
        rounds: row.rounds,
        attacks: row.attacks,
        damage_dealt: row.damage_dealt,
        damage_taken: row.damage_taken,
        damage_dealt_per_round: Number(row.rounds) > 0 ? Number(row.damage_dealt ?? 0) / Number(row.rounds) : null,
        damage_taken_per_round: Number(row.rounds) > 0 ? Number(row.damage_taken ?? 0) / Number(row.rounds) : null,
        damage_exchange_ratio: Number(row.damage_taken) > 0 ? Number(row.damage_dealt ?? 0) / Number(row.damage_taken) : null,
        crit_rate: row.crit_rate,
        officer_triggers: row.officer_triggers,
        score: row.score,
        source: row.source,
        created_at: row.created_at,
    };
}

function splitIdList(value: unknown) {
    return String(value ?? "")
        .split(/[,\s]+/g)
        .map((entry) => Number(entry.trim()))
        .filter((entry) => Number.isFinite(entry) && entry > 0)
        .slice(0, 12);
}

function avgNumber(values: any[]) {
    const nums = values.map((value) => Number(value)).filter((value) => Number.isFinite(value));
    return nums.length ? nums.reduce((sum, value) => sum + value, 0) / nums.length : null;
}

function compareMetric(rows: any[], key: string) {
    const values = rows.map((row) => Number(row[key])).filter((value) => Number.isFinite(value));
    if (!values.length) return { min: null, max: null, spread: null };
    const min = Math.min(...values);
    const max = Math.max(...values);
    return { min, max, spread: max - min };
}

export const createApi = () => {
    const app = express();
    app.use((req, res, next) => {
        const started = performance.now();
        res.once("finish", () => {
            const elapsed = Math.round(performance.now() - started);
            if (elapsed >= 500) {
                // Route patterns omit IDs, query strings, headers and credentials.
                console.warn(`[api-slow] ${req.method} ${req.route?.path ?? "unmatched"} status=${res.statusCode} elapsed_ms=${elapsed}`);
            }
        });
        next();
    });

    const allowedOrigins = envList("STFC_SYNC_CORS_ORIGINS", [
        "http://localhost:8080",
        "http://127.0.0.1:8080",
        "http://localhost:8086",
        "http://127.0.0.1:8086",
        "http://localhost:8087",
        "http://127.0.0.1:8087",
        "http://localhost:3000",
    ]);

    app.use(cors({
        origin(origin, callback) {
            if (!origin || allowedOrigins.includes(origin)) {
                callback(null, true);
                return;
            }
            try {
                const url = new URL(origin);
                const isLocalDevHost = url.hostname === "localhost" || url.hostname === "127.0.0.1";
                const port = Number(url.port);
                if (isLocalDevHost && Number.isFinite(port) && port >= 3000 && port <= 8099) {
                    callback(null, true);
                    return;
                }
            } catch {
                // Fall through to the normal rejected-origin path.
            }
            if (!rejectedOrigins.has(origin)) {
                rejectedOrigins.add(origin);
                console.warn(`CORS blocked for origin: ${origin}`);
            }
            callback(null, false);
        }
    }));

    installSyncTransport(app, db, requireApiClient);
    app.use(express.json({ limit: "200mb" }));
    app.use(express.urlencoded({ extended: true, limit: "200mb" }));
    installCrewTransfer(app, db, requireApiClient, gameData);
    app.get("/analysis/refresh-status", requireApiClient, (_req,res) => {
        res.json(maintenance.status());
    });

    app.get("/health", (_req, res) => {
        const dbExists = existsSync(DB_PATH);
        res.json({
            status: "ok",
            timestamp: new Date().toISOString(),
            database: {
                path: DB_PATH,
                exists: dbExists,
                bytes: dbExists ? statSync(DB_PATH).size : 0,
            },
        });
    });

    const overlayLimit = (value: unknown, fallback = 25) =>
        Math.max(1, Math.min(Number(value ?? fallback), 200));

    const overlayQuickScans = async (limit = 25) => {
        const rows = await readQueries.query({path: DB_PATH!, sql: `
            SELECT scan_id, source, player_id, player_name, scan_type, level,
                   owner_user_id, owner_id, owner_name, owner_level, owner_alliance_id,
                   num_drydocks, num_defence_platforms, current_shield_hp, max_shield_hp,
                   current_hp, max_hp, resources_json, shield_triggered_on, shield_expiry_time,
                   ceasefire_broken_at, decoded_json, raw_json, created_at, updated_at
            FROM stfc_quick_scans
            ORDER BY updated_at DESC, created_at DESC
            LIMIT ?
        `, params: [overlayLimit(limit)]});

        return rows.map(quickScanRow);
    };

    const overlayEventTracking = (limit = 25) => db.prepare(`
        SELECT e.event_id AS id, e.event_id, e.title AS name, e.event_type AS category,
               e.starts_at, e.ends_at, e.published_at,
               COUNT(p.player_id) AS member_count,
               COALESCE(SUM(p.score), 0) AS total_score,
               COALESCE(AVG(p.score), 0) AS avg_score,
               COALESCE(MAX(p.score), 0) AS top_score,
               MAX(p.updated_at) AS last_progress_at
        FROM stfc_alliance_events e
        LEFT JOIN stfc_alliance_event_player_scores p ON p.event_id = e.event_id
        GROUP BY e.event_id
        ORDER BY COALESCE(e.starts_at, e.published_at, e.created_at) DESC
        LIMIT ?
    `).all(overlayLimit(limit)) as any[];

    const overlayAlerts = (limit = 25) => recentTcZeroNodeAlerts(overlayLimit(limit)).map((row: any) => ({
        ...row,
        id: `tc-zero-${row.alert_id}`,
        alert_type: "tc_zero_node",
        subject_key: row.player_id ?? row.player_name ?? null,
        subject_name: row.player_name ?? row.player_id ?? "Unknown miner",
        severity: 3,
        message: `${row.player_name ?? row.player_id ?? "Unknown miner"} is at ${row.node_amount ?? 0} on a TC node in ${row.system_name ?? row.territory_name ?? "unknown system"}`,
        status: "open",
        due_at: null,
        created_at: row.first_seen_at,
        updated_at: row.last_seen_at,
    }));

    const overlayModHealth = () => ({
        status: "good", score: 100,
        summary: "Local sync is serving the in-game overlay.", checks: [],
    });

    const overlayHealth = async () => {
        const [counts] = await readQueries.query({path: DB_PATH!, sql: `SELECT
            (SELECT COUNT(*) FROM stfc_quick_scans) AS scans,
            (SELECT COUNT(*) FROM stfc_alliance_events) AS events,
            (SELECT COUNT(*) FROM stfc_tc_zero_node_alerts) AS alerts,
            (SELECT COUNT(*) FROM stfc_game_chat_messages) AS chat,
            (SELECT COUNT(*) FROM stfc_mod_preset_requests) AS presets`});

        return {
            ok: true,
            status: "ok",
            quick_scan_count: counts?.scans ?? 0,
            player_count: 0,
            alliance_activity_member_count: 0,
            network_packet_count: 0,
            officer_preset_count: counts?.presets ?? 0,
            fleet_preset_count: 0,
            active_event_count: counts?.events ?? 0,
            open_alert_count: counts?.alerts ?? 0,
            tc_zero_node_alert_count: counts?.alerts ?? 0,
            game_chat_message_count: counts?.chat ?? 0,
            mod_health: overlayModHealth(),
            server_time: new Date().toISOString(),
        };
    };

    const overlayBattleSummary = async (client?: ApiClient, limit = 5, playerHint?: string) => {
        const safeLimit = overlayLimit(limit, 5);
        const scope = eventAllianceScope("e", client);
        const playerFilters: string[] = [];
        const playerParams: any[] = [];

        if (client?.player_id) {
            playerFilters.push("COALESCE(mine.player_id, '') = ?");
            playerParams.push(client.player_id);
        }
        if (client?.display_name) {
            playerFilters.push("lower(COALESCE(mine.display_name, '')) LIKE '%' || lower(?) || '%'");
            playerParams.push(client.display_name);
        }
        if (playerHint?.trim()) {
            playerFilters.push("lower(COALESCE(mine.display_name, '')) LIKE '%' || lower(?) || '%'");
            playerParams.push(playerHint.trim());
        }

        const sideFilter = playerFilters.length
            ? `AND (${playerFilters.join(" OR ")})`
            : "AND mine.side = 'initiator'";

        try {
            const rows = await readQueries.query({path: DB_PATH!, sql: `
                WITH recent_events AS MATERIALIZED (
                    SELECT pb.event_id, pb.battle_time, pb.rounds, pb.attacks
                    FROM stfc_parsed_battles pb
                    JOIN stfc_events e ON e.id = pb.event_id
                    WHERE pb.battle_time IS NOT NULL
                      ${scope.sql}
                    ORDER BY pb.battle_time DESC, pb.event_id DESC
                    LIMIT 250
                ),
                ship_rows AS (
                    SELECT
                        re.event_id,
                        re.battle_time,
                        re.rounds,
                        re.attacks,
                        mine.side,
                        mine.ship_id,
                        mine.player_id,
                        mine.display_name,
                        mine.ship_name,
                        mine.ship_level,
                        mine.initial_hhp,
                        mine.final_hhp,
                        mine.max_hhp,
                        opp.display_name AS opponent_name,
                        opp.player_id AS opponent_player_id,
                        opp.ship_name AS opponent_ship_name,
                        opp.ship_level AS opponent_ship_level,
                        opp.initial_hhp AS opponent_initial_hhp,
                        opp.final_hhp AS opponent_final_hhp,
                        opp.max_hhp AS opponent_max_hhp
                    FROM recent_events re
                    JOIN stfc_parsed_ships mine ON mine.event_id = re.event_id
                    LEFT JOIN stfc_parsed_ships opp
                      ON opp.event_id = mine.event_id
                     AND COALESCE(opp.side, '') != COALESCE(mine.side, '')
                    WHERE 1=1
                      ${sideFilter}
                ),
                crew AS (
                    SELECT
                        event_id,
                        CAST(ship_id AS TEXT) AS ship_id,
                        MAX(CASE WHEN is_captain = 1 THEN officer_name END) AS captain_name,
                        GROUP_CONCAT(CASE WHEN is_bridge = 1 THEN officer_name END, ' | ') AS bridge_crew
                    FROM stfc_parsed_officers
                    WHERE event_id IN (SELECT event_id FROM recent_events)
                    GROUP BY event_id, CAST(ship_id AS TEXT)
                )
                SELECT
                    sr.event_id,
                    sr.battle_time,
                    e.type AS battle_type,
                    NULL AS encounter_family,
                    COALESCE(t.target_family, lower(sr.opponent_ship_name), lower(sr.opponent_name)) AS target_family,
                    NULL AS solo_or_group,
                    sr.side,
                    sr.display_name,
                    sr.display_name AS player_name,
                    sr.player_id,
                    sr.ship_name,
                    sr.ship_level,
                    NULL AS fleet_grade,
                    sr.opponent_name,
                    sr.opponent_ship_name,
                    sr.opponent_ship_level,
                    crew.captain_name,
                    crew.bridge_crew,
                    NULL AS below_deck_crew,
                    CAST(sr.rounds AS REAL) AS rounds,
                    CAST(sr.attacks AS REAL) AS attacks,
                    (COALESCE(sr.opponent_initial_hhp, 0) - COALESCE(sr.opponent_final_hhp, 0)) / NULLIF(CAST(sr.rounds AS REAL), 0) AS damage_dealt_per_round,
                    (COALESCE(sr.initial_hhp, 0) - COALESCE(sr.final_hhp, 0)) / NULLIF(CAST(sr.rounds AS REAL), 0) AS damage_taken_per_round,
                    (COALESCE(sr.opponent_initial_hhp, 0) - COALESCE(sr.opponent_final_hhp, 0)) / NULLIF((COALESCE(sr.initial_hhp, 0) - COALESCE(sr.final_hhp, 0)), 0) AS damage_exchange_ratio,
                    NULL AS avg_overall_mitigation_pct,
                    NULL AS crit_rate_dealt,
                    NULL AS hull_repair_per_round,
                    (COALESCE(sr.initial_hhp, 0) - COALESCE(sr.final_hhp, 0)) AS net_hull_damage_after_repairs,
                    NULL AS encounter_score,
                    sr.final_hhp,
                    sr.opponent_final_hhp
                FROM ship_rows sr
                JOIN stfc_events e ON e.id = sr.event_id
                LEFT JOIN crew ON crew.event_id = sr.event_id AND crew.ship_id = CAST(sr.ship_id AS TEXT)
                LEFT JOIN stfc_parsed_battle_targets t
                  ON t.event_id = sr.event_id
                 AND COALESCE(t.side, '') != COALESCE(sr.side, '')
                WHERE sr.rounds IS NOT NULL
                ORDER BY sr.battle_time DESC, sr.event_id DESC
                LIMIT ?
            `, params: [...scope.params, ...playerParams, safeLimit]});
            return rows.map((row: any) => {
                const result = Number(row.final_hhp ?? 0) > 0 && Number(row.opponent_final_hhp ?? 0) <= 0
                    ? "Victory"
                    : Number(row.final_hhp ?? 0) <= 0 && Number(row.opponent_final_hhp ?? 0) > 0
                        ? "Defeat"
                        : null;
                const playerName = row.player_name ?? row.display_name ?? client?.display_name ?? "Player";
                const targetName = row.target_family ?? row.opponent_ship_name ?? row.opponent_name ?? "target";
                const title = `${playerName}: ${row.ship_name ?? "Ship"}${row.ship_level ? ` L${row.ship_level}` : ""} vs ${targetName}${row.opponent_ship_level ? ` L${row.opponent_ship_level}` : ""}`;

                return {
                    ...row,
                    id: row.event_id,
                    title,
                    result,
                    damage: compactMetric(row.damage_dealt_per_round),
                    damage_taken: compactMetric(row.damage_taken_per_round),
                    trade: compactMetric(row.damage_exchange_ratio),
                    crit: row.crit_rate_dealt === null || row.crit_rate_dealt === undefined
                        ? null
                        : `${(Number(row.crit_rate_dealt) * 100).toFixed(1)}%`,
                    mitigation: row.avg_overall_mitigation_pct === null || row.avg_overall_mitigation_pct === undefined
                        ? null
                        : `${(Number(row.avg_overall_mitigation_pct) * 100).toFixed(1)}%`,
                    message: `${result ? `${result}: ` : ""}${row.ship_name ?? "Ship"} vs ${targetName}: ${row.rounds ?? "?"} rounds, ${compactMetric(row.damage_exchange_ratio)} trade.`,
                };
            });
        } catch (err) {
            if (err instanceof ReadQueryUnavailable) throw err;
            console.warn("Could not load overlay battle summary:", err);
            return [];
        }
    };

    app.get("/mod-overlay/health", analyticsRoute(async (_req, res) => {
        res.json(await overlayHealth());
    }));

    app.get("/mod-overlay/quick-scans", analyticsRoute(async (req, res) => {
        if (!quickScanServiceSettings().enabled) {
            res.json([]);
            return;
        }
        res.json(await overlayQuickScans(overlayLimit(req.query.limit)));
    }));

    app.get("/mod-overlay/alliance-activity", (_req, res) => {
        res.json([]);
    });

    app.get("/mod-overlay/event-tracking", (req, res) => {
        res.json(overlayEventTracking(overlayLimit(req.query.limit)));
    });

    app.get("/mod-overlay/alerts", (req, res) => {
        res.json(overlayAlerts(overlayLimit(req.query.limit)));
    });

    app.get("/mod-overlay/recommendations/today", (_req, res) => {
        res.json({ recommendations: [], server_time: new Date().toISOString() });
    });

    app.get("/mod-overlay/crew-recommendations", (_req, res) => {
        res.json([]);
    });

    app.get("/mod-overlay/territory/zero-node-alerts", (req, res) => {
        const alerts = recentTcZeroNodeAlerts(overlayLimit(req.query.limit));
        res.json({ ok: true, count: alerts.length, alerts, server_time: new Date().toISOString() });
    });

    app.get("/mod-overlay/overlay-intel", analyticsRoute(async (req, res) => {
        const limit = overlayLimit(req.query.limit);
        const quickScans = quickScanServiceSettings().enabled ? await overlayQuickScans(limit) : [];
        const alerts = overlayAlerts(limit);
        const events = overlayEventTracking(limit);
        const zeroNodeAlerts = recentTcZeroNodeAlerts(limit);
        const battleSummary = await overlayBattleSummary(undefined, limit);

        res.json({
            ok: true,
            recent_targets: quickScans,
            targets: quickScans,
            shield_watch: quickScans.filter((scan) => Boolean(scan.shield_expiry_time)),
            shields: quickScans.filter((scan) => Boolean(scan.shield_expiry_time)),
            latest_battle: battleSummary[0] ?? null,
            battle_summary: battleSummary,
            network_packets: [],
            active_events: events,
            event_tracking: events,
            open_alerts: alerts,
            alerts,
            tc_zero_node_alerts: zeroNodeAlerts,
            zero_node_alerts: zeroNodeAlerts,
            recommendations: [],
            event_value_notes: [],
            mod_health: overlayModHealth(),
            action_cards: alerts.slice(0, 5).map((alert) => ({
                priority: 800,
                severity: alert.severity,
                type: alert.alert_type,
                title: "TC zero-node miner",
                detail: alert.message,
                action: "Check the Mining tab for the latest row.",
                due_at: alert.updated_at,
            })),
            bridge_status: getGameChatBridgeStatus(),
            ingest_status: {},
            mod_status: { game_chat_sockets: getGameChatSocketCount() },
            db_diagnostics: {},
            server_time: new Date().toISOString(),
        });
    }));

    app.post("/mod-overlay/submit", async (req, res) => {
        try {
            const result = await ingestRequestBody(req.body, undefined);
            res.status(result.ok ? 200 : 400).json(result);
        } catch (err) {
            console.error("Mod overlay ingest failed:", err);
            res.status(500).json({ error: err instanceof Error ? err.message : "Mod overlay ingest failed" });
        }
    });

    app.post("/auth/self-register", (req, res) => {
        if (!selfRegistrationEnabled()) {
            res.status(403).json({ error: "Self registration is disabled" });
            return;
        }

        if (!allowSelfRegisterAttempt(req)) {
            res.status(429).json({ error: "Too many registration attempts. Try again later." });
            return;
        }

        const displayName = String(req.body?.display_name ?? req.body?.player_name ?? "").trim().slice(0, 80);
        const allianceId = String(req.body?.alliance_id ?? process.env.STFC_DEFAULT_ALLIANCE_ID ?? "default")
            .trim()
            .slice(0, 80) || "default";
        const playerId = textOrNull(req.body?.player_id);
        const inviteCode = String(req.body?.invite_code ?? "").trim();
        const requiredInviteCode = process.env.STFC_SELF_REGISTER_INVITE_CODE?.trim();
        const battlelogsShared = req.body?.battlelogs_shared === undefined ? 1 : (req.body.battlelogs_shared ? 1 : 0);

        if (!displayName) {
            res.status(400).json({ error: "display_name is required" });
            return;
        }

        if (displayName.length < 2) {
            res.status(400).json({ error: "display_name must be at least 2 characters" });
            return;
        }

        if (requiredInviteCode && inviteCode !== requiredInviteCode) {
            res.status(403).json({ error: "Invite code is invalid" });
            return;
        }

        const existingActive = db.prepare(`
            SELECT id, created_at
            FROM api_clients
            WHERE lower(display_name) = lower(?)
              AND alliance_id = ?
              AND is_active = 1
            ORDER BY id DESC
            LIMIT 1
        `).get(displayName, allianceId) as { id: number; created_at: string } | undefined;

        if (existingActive && envFlag("STFC_SELF_REGISTER_BLOCK_DUPLICATE_NAMES", true)) {
            res.status(409).json({
                error: "An active token already exists for that player/alliance. Ask an admin to revoke it or create a replacement.",
            });
            return;
        }

        const token = randomBytes(32).toString("hex");
        const result = db.prepare(`
            INSERT INTO api_clients (api_key, display_name, player_id, alliance_id, can_read_mcp, can_write_mcp, battlelogs_shared, is_active)
            VALUES (?, ?, ?, ?, 1, 0, ?, 1)
        `).run(token, displayName, playerId, allianceId, battlelogsShared);

        res.status(201).json({
            ok: true,
            id: Number(result.lastInsertRowid),
            api_key: token,
            display_name: displayName,
            player_id: playerId,
            alliance_id: allianceId,
            can_read_mcp: 1,
            can_write_mcp: 0,
            battlelogs_shared: battlelogsShared,
            is_active: 1,
            token_notice: "This token is only shown once. Save it now.",
        });
    });

    app.post("/game-chat/send", requireApiClient, (req, res) => {
        const message = String(req.body?.message ?? "").trim();
        const channelId = textOrNull(req.body?.channel_id ?? req.body?.channelId) ?? process.env.STFC_GAME_CHAT_ALLIANCE_CHANNEL_ID ?? null;
        if (!message) {
            res.status(400).json({ ok: false, error: "message is required" });
            return;
        }

        if (message.length > 450) {
            res.status(400).json({ ok: false, error: "message must be 450 characters or less" });
            return;
        }

        const sent = sendGameChatMessage(message, "discord", channelId);
        res.json({ ok: sent > 0, sent, connected: sent > 0, channel_id: channelId });
    });

    app.get("/game-chat/status", requireApiClient, (_req, res) => {
        const connectedSockets = getGameChatSocketCount();
        const latestInbound = db.prepare(`
            SELECT channel_id, sender_name, text, handled, reply_count, error, captured_at, created_at
            FROM stfc_game_chat_messages
            ORDER BY game_chat_message_id DESC
            LIMIT 1
        `).get() as any;
        res.json({
            ok: true,
            connected: connectedSockets > 0,
            connected_sockets: connectedSockets,
            tcp_bridge_host: process.env.STFC_TCP_BRIDGE_HOST ?? "127.0.0.1",
            tcp_bridge_port: Number(process.env.STFC_TCP_BRIDGE_PORT ?? process.env.STFC_TCP_PORT ?? 8094),
            bridge: getGameChatBridgeStatus(),
            latest_inbound: latestInbound ?? null,
        });
    });

    app.post("/mod/officer-preset-slot1", requireApiClient, (req, res) => {
        const client = res.locals.apiClient as ApiClient | undefined;
        if (!canUseOfficerPresetMod(client)) {
            res.status(403).json({ ok: false, error: "This token cannot send fleet presets to a connected mod." });
            return;
        }

        const payload = req.body?.preset && typeof req.body.preset === "object" ? req.body.preset : req.body ?? {};
        const slotOrder = 1;
        const name = String(payload.preset_name ?? payload.name ?? "MPC Slot 1").trim().slice(0, 80) || "MPC Slot 1";
        const crew = payload.crew && typeof payload.crew === "object" ? payload.crew : {};
        const rawOfficerIds = Array.isArray(crew.officer_ids)
            ? crew.officer_ids
            : Array.isArray(payload.officer_ids)
                ? payload.officer_ids
                : [];
        const officerIds = rawOfficerIds
            .map((id: unknown) => Number(id))
            .filter((id: number) => Number.isFinite(id) && id > 0)
            .slice(0, 20);

        if (officerIds.length < 3) {
            res.status(400).json({ ok: false, error: "At least captain and two bridge officer ids are required." });
            return;
        }

        const requestId = String(payload.request_id ?? payload.requestId ?? randomBytes(16).toString("hex"));
        const framePayload = {
            ...payload,
            type: "officer_preset_candidate",
            version: 1,
            request_id: requestId,
            preset_name: name,
            slot_order: slotOrder,
            officer_ids: officerIds,
            crew: {
                ...crew,
                officer_ids: officerIds,
            },
            override: {
                ...(payload.override && typeof payload.override === "object" ? payload.override : {}),
                slot_order: slotOrder,
                requires_confirmation: true,
                target: "officer_preset_slot_1",
            },
            requested_at: new Date().toISOString(),
        };

        db.prepare(`
            INSERT OR REPLACE INTO stfc_mod_preset_requests (
                request_id, slot_order, preset_name, officer_ids_json, payload_json,
                status, mod_ok, mod_reason, sent_at, acknowledged_at, updated_at
            )
            VALUES (?, ?, ?, ?, ?, 'sent', NULL, NULL, CURRENT_TIMESTAMP, NULL, CURRENT_TIMESTAMP)
        `).run(requestId, slotOrder, name, JSON.stringify(officerIds), JSON.stringify(framePayload));

        const sent = sendModBridgeFrame("officer_preset_update_request", framePayload, "ship-comparison");
        if (sent === 0) {
            db.prepare(`
                UPDATE stfc_mod_preset_requests
                SET status = 'not_connected',
                    mod_ok = 0,
                    mod_reason = 'No connected mod socket',
                    updated_at = CURRENT_TIMESTAMP
                WHERE request_id = ?
            `).run(requestId);
        }
        res.json({
            ok: sent > 0,
            sent,
            connected: sent > 0,
            request_id: requestId,
            slot_order: slotOrder,
            preset_name: name,
            officer_ids: officerIds,
            message: sent > 0
                ? "Preset request sent to the connected mod."
                : "No connected mod socket. Start the game with the mod and try again.",
        });
    });

    app.get("/mod/officer-preset-slot1/status", requireApiClient, (_req, res) => {
        const client = res.locals.apiClient as ApiClient | undefined;
        if (!canUseOfficerPresetMod(client)) {
            res.status(403).json({ ok: false, error: "This token cannot view connected mod preset status." });
            return;
        }

        const latest = db.prepare(`
            SELECT request_id, slot_order, preset_name, officer_ids_json, status, mod_ok, mod_reason,
                   sent_at, acknowledged_at, updated_at
            FROM stfc_mod_preset_requests
            ORDER BY datetime(updated_at) DESC
            LIMIT 1
        `).get() as any;

        res.json({
            ok: true,
            connected: getGameChatSocketCount() > 0,
            latest: latest
                ? {
                    ...latest,
                    officer_ids: safeJsonArray(latest.officer_ids_json),
                }
                : null,
        });
    });

    app.get("/game-chat/recent", requireApiClient, (req, res) => {
        const limit = Math.max(1, Math.min(Number(req.query.limit ?? 25), 100));
        const rows = db.prepare(`
            SELECT game_chat_message_id, message_id, sender_id, sender_name, channel_id, text,
                   is_alliance, command_prefix, handled, ignored_reason, reply_count, answer_preview, error,
                   captured_at, created_at
            FROM stfc_game_chat_messages
            ORDER BY game_chat_message_id DESC
            LIMIT ?
        `).all(limit);

        res.json({ count: rows.length, messages: rows });
    });

    app.get("/auth/me", requireApiClient, (_req, res) => {
        const client = res.locals.apiClient as ApiClient | undefined;
        res.json({
            ok: true,
            client: client ?? null,
            capabilities: {
                officer_preset_mod: canUseOfficerPresetMod(client),
            },
        });
    });

    app.patch("/auth/me/battlelog-sharing", requireApiClient, (req, res) => {
        const client = res.locals.apiClient as ApiClient;
        const battlelogsShared = req.body?.battlelogs_shared ? 1 : 0;
        if (client.id <= 0) {
            res.status(400).json({ error: "Environment tokens do not have editable battle-log sharing settings." });
            return;
        }

        db.prepare(`
            UPDATE api_clients
            SET battlelogs_shared = ?
            WHERE id = ?
        `).run(battlelogsShared, client.id);

        client.battlelogs_shared = battlelogsShared;
        res.json({ ok: true, battlelogs_shared: battlelogsShared, client });
    });

    app.post("/discord/bind-codes", requireApiClient, (_req, res) => {
        const client = res.locals.apiClient as ApiClient;
        const expiresAt = new Date(Date.now() + 10 * 60 * 1000).toISOString();

        db.prepare(`
            DELETE FROM stfc_discord_bind_codes
            WHERE claimed_at IS NOT NULL
               OR datetime(expires_at) <= datetime('now', '-1 hour')
        `).run();

        let code = "";
        let inserted = false;
        for (let attempt = 0; attempt < 8 && !inserted; attempt += 1) {
            code = generateDiscordBindCode();
            try {
                db.prepare(`
                    INSERT INTO stfc_discord_bind_codes (
                        api_client_id, alliance_id, code_hash, expires_at
                    )
                    VALUES (?, ?, ?, ?)
                `).run(client.id, client.alliance_id ?? null, hashDiscordBindCode(code), expiresAt);
                inserted = true;
            } catch (error) {
                if (!String(error).includes("UNIQUE")) throw error;
            }
        }

        if (!inserted) {
            res.status(503).json({ error: "Could not generate a unique Discord bind code. Try again." });
            return;
        }

        res.status(201).json({
            ok: true,
            code,
            expires_at: expiresAt,
            command: `/tc-bind-code code:${code}`,
            ttl_seconds: 600,
        });
    });

    app.post("/discord/bind-codes/claim", (req, res) => {
        const code = String(req.body?.code ?? "").trim();
        if (!/^\d{6}$/.test(code)) {
            res.status(400).json({ error: "Bind code must be a 6 digit code." });
            return;
        }

        const row = db.prepare(`
            SELECT
                bc.bind_code_id,
                bc.expires_at,
                bc.claimed_at,
                ac.api_key,
                ac.display_name,
                ac.alliance_id,
                ac.is_active
            FROM stfc_discord_bind_codes bc
            JOIN api_clients ac ON ac.id = bc.api_client_id
            WHERE bc.code_hash = ?
            LIMIT 1
        `).get(hashDiscordBindCode(code)) as any;

        if (!row || row.claimed_at || new Date(row.expires_at).getTime() <= Date.now()) {
            res.status(404).json({ error: "Bind code is invalid, expired, or already used." });
            return;
        }

        if (!row.is_active) {
            res.status(403).json({ error: "The API client for this bind code is inactive." });
            return;
        }

        db.prepare(`
            UPDATE stfc_discord_bind_codes
            SET claimed_at = CURRENT_TIMESTAMP,
                claimed_by_guild_id = ?,
                claimed_by_channel_id = ?,
                claimed_by_user_id = ?
            WHERE bind_code_id = ? AND claimed_at IS NULL
        `).run(
            req.body?.guild_id ? String(req.body.guild_id).slice(0, 40) : null,
            req.body?.channel_id ? String(req.body.channel_id).slice(0, 40) : null,
            req.body?.user_id ? String(req.body.user_id).slice(0, 40) : null,
            row.bind_code_id,
        );

        res.json({
            ok: true,
            api_key: row.api_key,
            api_base_url: process.env.STFC_PUBLIC_API_BASE_URL ?? `${req.protocol}://${req.get("host")}`,
            display_name: row.display_name,
            alliance_id: row.alliance_id,
        });
    });

    app.get("/discord/bindings", requireApiClient, (req, res) => {
        const client = res.locals.apiClient as ApiClient | undefined;
        const token = requestToken(req);
        const rows = discordBindingsForToken(token, client);
        res.json({
            count: rows.length,
            bindings: rows.map((row) => ({
                guild_id: row.guild_id,
                channel_id: row.channel_id,
                created_by_discord_user_id: row.created_by_discord_user_id ?? null,
                enabled: row.enabled === undefined ? 1 : row.enabled,
                created_at: row.created_at ?? null,
                updated_at: row.updated_at ?? null,
            })),
        });
    });

    app.post("/profile/snapshot", requireApiClient, (req, res) => {
        try {
            const result = savePlayerProfileSnapshot(req.body, res.locals.apiClient as ApiClient | undefined);
            res.json({ ok: true, ...result });
        } catch (error) {
            res.status(400).json({
                error: error instanceof Error ? error.message : "Could not save profile snapshot",
            });
        }
    });

    app.get("/news", requireApiClient, (req, res) => {
        const limit = Math.max(1, Math.min(Number(req.query.limit ?? 50), 200));
        const rows = db.prepare(`
            SELECT news_id, source, category, title, summary, body_text, url, image_url,
                   starts_at, ends_at, published_at, updated_at, created_at, posted_discord_at
            FROM stfc_game_news
            ORDER BY COALESCE(published_at, starts_at, created_at) DESC
            LIMIT ?
        `).all(limit);
        res.json({ count: rows.length, news: rows });
    });

    app.get('/alliance-events', requireApiClient, async (req, res) => {
        try {
            const now = new Date();
            const fromDate = new Date(now);
            fromDate.setDate(now.getDate() - 2);

            const toDate = new Date(now);
            toDate.setDate(now.getDate() + 30);

            const fromMs = fromDate.getTime();
            const toMs = toDate.getTime();
            const limit = Math.max(1, Math.min(Number(req.query.limit ?? 200), 500));
            const calendar = Array.isArray((gameData as any)?.events?.calendar)
                ? ((gameData as any).events.calendar as any[])
                : [];

            const normalizeStfcSpaceTitle = (value: unknown) => {
                const title = String(value ?? "").trim();
                const tcMatch = title.match(/^TC_([^_]+)_T(\d+)$/i);
                if (tcMatch) return `Territory Capture: ${tcMatch[1]} T${tcMatch[2]}`;
                if (/^[a-f0-9]{40}$/i.test(title)) return "Territory Capture";
                return title || "Unknown Event";
            };

            const groupedStfcSpaceEvents = new Map<string, any>();
            for (const ev of calendar
                .map((ev: any) => ({
                    event_id: `stfc_space:${ev.id}:${ev.starts_at ?? ""}:${ev.ends_at ?? ""}:${ev.bucket ?? ""}`,
                    source_news_id: null,
                    source: "stfc_space",
                    event_type: ev.type === null || ev.type === undefined ? "game_event" : `event_type_${ev.type}`,
                    title: normalizeStfcSpaceTitle(ev.title ?? ev.id),
                    description: null,
                    starts_at: ev.starts_at ?? null,
                    ends_at: ev.ends_at ?? null,
                    published_at: null,
                    url: ev.url ?? (ev.id ? `https://stfc.space/events/${ev.id}` : null),
                    created_at: (gameData as any)?.events?.fetched_at ?? new Date().toISOString(),
                    updated_at: (gameData as any)?.events?.fetched_at ?? new Date().toISOString(),
                    variant_count: 1,
                }))
                .filter((ev: any) => {
                    const starts = ev.starts_at ? new Date(ev.starts_at).getTime() : Number.NaN;
                    const ends = ev.ends_at ? new Date(ev.ends_at).getTime() : Number.NaN;
                    if (!Number.isFinite(starts) || !Number.isFinite(ends)) return true;
                    return ends >= fromMs && starts <= toMs;
                })) {
                const key = [
                    ev.source,
                    ev.title.toLowerCase(),
                    ev.starts_at ?? "",
                    ev.ends_at ?? "",
                ].join("|");
                const existing = groupedStfcSpaceEvents.get(key);
                if (existing) {
                    existing.variant_count += 1;
                    if (!existing.url && ev.url) existing.url = ev.url;
                } else {
                    groupedStfcSpaceEvents.set(key, ev);
                }
            }

            const stfcSpaceEvents = [...groupedStfcSpaceEvents.values()];

            const dbEvents = db.prepare(`
                SELECT event_id, source_news_id, source, event_type, title, description,
                       starts_at, ends_at, published_at, url, created_at, updated_at
                FROM stfc_alliance_events
                WHERE event_type != 'news'
                  AND source NOT IN ('official_stfc_news')
                  AND (starts_at IS NOT NULL OR ends_at IS NOT NULL)
                  AND (starts_at IS NULL OR starts_at <= ?)
                  AND (ends_at IS NULL OR ends_at >= ?)
                ORDER BY COALESCE(starts_at, published_at, created_at) ASC, title ASC
                LIMIT ?
            `).all(toDate.toISOString(), fromDate.toISOString(), limit) as any[];

            const newsEventRows = db.prepare(`
                SELECT
                    'news-event:' || news_id AS event_id,
                    news_id AS source_news_id,
                    source,
                    CASE
                        WHEN lower(title) LIKE '%incursion%' THEN 'incursion'
                        WHEN lower(title) LIKE '%territory%' OR lower(title) LIKE '% tc %' THEN 'territory'
                        WHEN lower(title) LIKE '%tournament%' THEN 'tournament'
                        WHEN lower(title) LIKE '%battle pass%' THEN 'battle_pass'
                        ELSE 'news_event'
                    END AS event_type,
                    title,
                    COALESCE(summary, body_text) AS description,
                    starts_at,
                    ends_at,
                    published_at,
                    url,
                    created_at,
                    updated_at
                FROM stfc_game_news
                WHERE (
                    lower(title) LIKE '%event%'
                    OR lower(title) LIKE '%incursion%'
                    OR lower(title) LIKE '%territory%'
                    OR lower(title) LIKE '%tournament%'
                    OR lower(title) LIKE '%battle pass%'
                    OR lower(title) LIKE '%leaderboard%'
                    OR lower(title) LIKE '%arc%'
                    OR lower(title) LIKE '%patch notes%'
                )
                ORDER BY COALESCE(published_at, created_at) DESC
                LIMIT ?
            `).all(limit) as any[];

            const byId = new Map<string, any>();
            for (const ev of [...stfcSpaceEvents, ...dbEvents, ...newsEventRows]) {
                byId.set(String(ev.event_id), ev);
            }

            const events = [...byId.values()]
                .sort((a, b) => {
                    const left = String(a.starts_at ?? a.published_at ?? a.created_at ?? "");
                    const right = String(b.starts_at ?? b.published_at ?? b.created_at ?? "");
                    return right.localeCompare(left) || String(a.title).localeCompare(String(b.title));
                })
                .slice(0, limit);

            return res.json({
                count: events.length,
                source: "game-data/all.json",
                game_data_version: (gameData as any)?.version ?? null,
                game_data_events_fetched_at: (gameData as any)?.events?.fetched_at ?? null,
                events,
            });

        } catch (err: any) {
            console.error("[alliance-events] Failed to load event calendar:", err.message);
            return res.status(500).json({
                error: "Failed to load alliance events.",
                events: [],
            });
        }
    });

    app.post("/alliance-events/ingest", requireApiClient, (req, res) => {
        try {
            const source = String(req.body?.source ?? req.body?.type ?? "alliance_event_sync").trim() || "alliance_event_sync";
            const items = normalizeNewsPayload(req.body, source);
            const result = saveNewsItems(items);
            res.json({ ok: true, ...result });
        } catch (error) {
            res.status(400).json({
                error: error instanceof Error ? error.message : "Could not save alliance events",
            });
        }
    });

    app.get("/alliance-events/scores", requireApiClient, (req, res) => {
        const limit = Math.max(1, Math.min(Number(req.query.limit ?? 25), 100));
        const eventId = typeof req.query.event_id === "string" ? req.query.event_id.trim() : "";
        const client = res.locals.apiClient as ApiClient | undefined;
        const where: string[] = [];
        const params: any[] = [];

        if (envFlag("STFC_ENFORCE_ALLIANCE_SCOPING", false) && client?.alliance_id) {
            where.push("s.alliance_id = ?");
            params.push(client.alliance_id);
        }

        if (eventId) {
            where.push("s.event_id = ?");
            params.push(eventId);
        }

        const whereSql = where.length ? `WHERE ${where.join(" AND ")}` : "";
        const snapshots = db.prepare(`
            SELECT s.snapshot_id, s.alliance_id, s.event_id, s.event_title, s.event_type,
                   s.starts_at, s.ends_at, s.captured_at, s.source, s.created_at, s.updated_at,
                   COUNT(p.player_name) AS player_count,
                   MAX(p.score) AS top_score
            FROM stfc_alliance_event_score_snapshots s
            LEFT JOIN stfc_alliance_event_player_scores p ON p.snapshot_id = s.snapshot_id
            ${whereSql}
            GROUP BY s.snapshot_id
            ORDER BY datetime(s.captured_at) DESC, s.updated_at DESC
            LIMIT ?
        `).all(...params, limit) as any[];

        if (!snapshots.length) {
            res.json({ count: 0, snapshots: [] });
            return;
        }

        const snapshotIds = snapshots.map((snapshot) => String(snapshot.snapshot_id));
        const placeholders = snapshotIds.map(() => "?").join(",");
        const players = db.prepare(`
            SELECT snapshot_id, event_id, alliance_id, player_id, player_name, alliance_tag,
                   rank, score, level, ops_level, created_at, updated_at
            FROM stfc_alliance_event_player_scores
            WHERE snapshot_id IN (${placeholders})
            ORDER BY snapshot_id ASC, COALESCE(rank, 999999) ASC, score DESC, player_name ASC
        `).all(...snapshotIds) as any[];

        const playersBySnapshot = new Map<string, any[]>();
        for (const player of players) {
            const key = String(player.snapshot_id);
            if (!playersBySnapshot.has(key)) playersBySnapshot.set(key, []);
            playersBySnapshot.get(key)!.push(player);
        }

        res.json({
            count: snapshots.length,
            snapshots: snapshots.map((snapshot) => ({
                ...snapshot,
                players: playersBySnapshot.get(String(snapshot.snapshot_id)) ?? [],
            })),
        });
    });

    app.post("/alliance-events/scores/ingest", requireApiClient, (req, res) => {
        try {
            const client = res.locals.apiClient as ApiClient | undefined;
            const source = String(req.body?.source ?? req.body?.type ?? "alliance_event_scores").trim() || "alliance_event_scores";
            const snapshots = normalizeAllianceEventScoresPayload(req.body, source).map((snapshot) => ({
                ...snapshot,
                alliance_id: snapshot.alliance_id ?? client?.alliance_id ?? null,
            }));
            if (!snapshots.length) {
                res.status(400).json({
                    error: "No alliance event score rows found in payload. Send an event object plus a players/scores/leaderboard array.",
                });
                return;
            }

            const result = saveAllianceEventScoreSnapshots(snapshots);
            res.json({ ok: true, type: "alliance_event_scores", ...result });
        } catch (error) {
            res.status(400).json({
                error: error instanceof Error ? error.message : "Could not save alliance event scores",
            });
        }
    });

    app.get("/territory/slots", requireApiClient, (req, res) => {
        const limit = Math.max(1, Math.min(Number(req.query.limit ?? 100), 500));
        const zone = Number(req.query.zone ?? 0);
        const system = typeof req.query.system === "string" ? req.query.system.trim() : "";
        const scope = reminderScopeWhere(res.locals.apiClient as ApiClient | undefined);
        const where = [scope.sql];
        const params: any[] = [...scope.params];

        if (Number.isFinite(zone) && zone >= 1 && zone <= 5) {
            where.push("zone_number = ?");
            params.push(zone);
        }
        if (system) {
            where.push("(system_name LIKE ? OR territory_name LIKE ?)");
            params.push(`%${system}%`, `%${system}%`);
        }

        const rows = db.prepare(`
            SELECT slot_id, alliance_id, zone_number, system_id, system_name, territory_name,
                   territory_type, starts_at, ends_at, state, source, created_at, updated_at
            FROM stfc_territory_slots
            WHERE ${where.join(" AND ")}
            ORDER BY
                CASE WHEN starts_at IS NULL THEN 1 ELSE 0 END,
                datetime(starts_at) ASC,
                updated_at DESC
            LIMIT ?
        `).all(...params, limit) as any[];

        res.json({ count: rows.length, slots: rows });
    });

    app.post("/territory/slots/ingest", requireApiClient, (req, res) => {
        const source = String(req.body?.source ?? req.body?.type ?? req.body?.endpoint ?? "territory_slots").trim() || "territory_slots";
        const slots = normalizeTerritorySlotsPayload(req.body, source);
        if (!slots.length) {
            res.status(400).json({
                error: "No territory slot rows found in payload. Capture the response body from get_alliance_territory_slots, not only the request body.",
            });
            return;
        }

        const client = res.locals.apiClient as ApiClient | undefined;
        const scopedSlots = slots.map((slot) => ({
            ...slot,
            alliance_id: slot.alliance_id ?? client?.alliance_id ?? null,
        }));
        const result = saveTerritorySlots(scopedSlots);
        res.json({ ok: true, type: "territory_slots", ...result });
    });

    app.get("/territory/zero-node-alerts", requireApiClient, (req, res) => {
        const limit = Math.max(1, Math.min(Number(req.query.limit ?? 50), 200));
        const rows = recentTcZeroNodeAlerts(limit);
        res.json({ ok: true, count: rows.length, alerts: rows });
    });

    app.post("/territory/zero-node-alerts/:id/mark-sent", requireApiClient, (req, res) => {
        const alertId = Number(req.params.id);
        if (!Number.isFinite(alertId) || alertId <= 0) {
            res.status(400).json({ ok: false, error: "valid alert id is required" });
            return;
        }

        const sentAt = String(req.body?.sent_at ?? req.body?.sentAt ?? new Date().toISOString());
        const sendCount = Math.max(1, Number(req.body?.send_count ?? req.body?.sendCount ?? 1));
        const result = db.prepare(`
            UPDATE stfc_tc_zero_node_alerts
            SET last_announced_at = ?,
                announce_count = announce_count + 1,
                last_send_count = ?
            WHERE alert_id = ?
        `).run(sentAt, sendCount, alertId);

        res.status(result.changes > 0 ? 200 : 404).json({
            ok: result.changes > 0,
            alert_id: alertId,
            changed: result.changes,
        });
    });

    app.post("/territory/zero-node-alerts/ingest", requireApiClient, (req, res) => {
        try {
            const result = ingestTcZeroNodeObservation({
                ...req.body,
                type: req.body?.type ?? "tc_zero_node_observation",
                source: req.body?.source ?? "api",
            });
            res.status(result.ok ? 200 : 400).json(result);
        } catch (error) {
            res.status(500).json({ ok: false, error: error instanceof Error ? error.message : String(error) });
        }
    });

    app.get("/territory/reminders", requireApiClient, (req, res) => {
        const limit = Math.max(1, Math.min(Number(req.query.limit ?? 50), 200));
        const zone = Number(req.query.zone ?? 0);
        const system = typeof req.query.system === "string" ? req.query.system.trim() : "";
        const scope = reminderScopeWhere(res.locals.apiClient as ApiClient | undefined);
        const where = [scope.sql];
        const params: any[] = [...scope.params];

        if (Number.isFinite(zone) && zone >= 1 && zone <= 5) {
            where.push("zone_number = ?");
            params.push(zone);
        }
        if (system) {
            where.push("system_name LIKE ?");
            params.push(`%${system}%`);
        }

        const rows = db.prepare(`
            SELECT reminder_id, alliance_id, created_by, zone_number, system_name, system_id,
                   territory_name, territory_type, starts_at, local_time_label, reminder_offsets_json,
                   note, discord_channel_label, discord_guild_id, discord_channel_id, discord_delivery_mode,
                   CASE WHEN COALESCE(discord_webhook_url, '') <> '' THEN 1 ELSE 0 END AS has_discord_webhook,
                   status, posted_discord_at, last_error, created_at, updated_at
            FROM stfc_territory_reminders
            WHERE ${where.join(" AND ")}
            ORDER BY datetime(starts_at) DESC, reminder_id DESC
            LIMIT ?
        `).all(...params, limit) as any[];

        res.json({
            count: rows.length,
            reminders: rows.map((row) => ({
                ...row,
                reminder_offsets: parseReminderOffsetsJson(row.reminder_offsets_json),
                reminder_offsets_json: undefined,
            })),
        });
    });

    app.post("/territory/reminders", requireApiClient, (req, res) => {
        const client = res.locals.apiClient as ApiClient | undefined;
        const token = requestToken(req);
        const zone = Number(req.body?.zone_number ?? req.body?.zone);
        const systemName = String(req.body?.system_name ?? req.body?.system ?? "").trim().slice(0, 120);
        const startsAtInput = String(req.body?.starts_at ?? req.body?.start_time ?? "").trim();
        const startsAtDate = new Date(startsAtInput);
        const offsets = normalizeReminderOffsets(req.body?.reminder_offsets ?? req.body?.offsets);
        const requestedAllianceId = String(req.body?.alliance_id ?? "").trim();
        const allianceId = client?.alliance_id ?? (requestedAllianceId || null);
        const webhookResult = cleanDiscordWebhookUrl(req.body?.discord_webhook_url);
        if (webhookResult && "error" in webhookResult) {
            res.status(400).json({ error: webhookResult.error });
            return;
        }
        const discordWebhookUrl = webhookResult && "url" in webhookResult ? webhookResult.url : null;
        const discordDeliveryMode = normalizeDiscordDeliveryMode(req.body?.discord_delivery_mode, !!discordWebhookUrl);
        if (discordDeliveryMode !== "swatbot" && !discordWebhookUrl && !territoryDiscordWebhookUrl()) {
            res.status(400).json({ error: "Discord webhook URL is required for webhook delivery." });
            return;
        }

        const requestedGuildId = cleanDiscordSnowflake(req.body?.discord_guild_id ?? req.body?.guild_id);
        const requestedChannelId = cleanDiscordSnowflake(req.body?.discord_channel_id ?? req.body?.channel_id);
        let discordGuildId: string | null = null;
        let discordChannelId: string | null = null;
        if (discordDeliveryMode === "swatbot" || discordDeliveryMode === "both") {
            const bindings = discordBindingsForToken(token, client);
            const selectedBinding = requestedChannelId
                ? bindings.find((binding) =>
                    String(binding.channel_id) === requestedChannelId
                    && (!requestedGuildId || String(binding.guild_id) === requestedGuildId))
                : bindings[0];

            if (!selectedBinding?.guild_id || !selectedBinding?.channel_id) {
                res.status(400).json({
                    error: "No SwatBot Discord channel is bound for this token. Create a bind code and run /tc-bind-code in the Discord channel first.",
                });
                return;
            }

            discordGuildId = String(selectedBinding.guild_id);
            discordChannelId = String(selectedBinding.channel_id);
        }

        if (!Number.isInteger(zone) || zone < 1 || zone > 5) {
            res.status(400).json({ error: "zone_number must be 1 through 5" });
            return;
        }
        if (!systemName) {
            res.status(400).json({ error: "system_name is required" });
            return;
        }
        if (!startsAtInput || Number.isNaN(startsAtDate.getTime())) {
            res.status(400).json({ error: "starts_at must be a valid date/time" });
            return;
        }
        if (!offsets.length) {
            res.status(400).json({ error: "At least one reminder offset is required" });
            return;
        }

        const create = db.transaction(() => {
            const result = db.prepare(`
                INSERT INTO stfc_territory_reminders (
                    api_client_id, alliance_id, created_by, zone_number, system_name, system_id,
                    territory_name, territory_type, starts_at, local_time_label, reminder_offsets_json,
                    note, discord_channel_label, discord_guild_id, discord_channel_id,
                    discord_webhook_url, discord_delivery_mode,
                    recurrence, recurrence_interval_days
                )
                VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'weekly', 7)
            `).run(
                client?.id ?? null,
                allianceId,
                client?.display_name ?? null,
                zone,
                systemName,
                req.body?.system_id ? String(req.body.system_id).trim().slice(0, 80) : null,
                req.body?.territory_name ? String(req.body.territory_name).trim().slice(0, 120) : null,
                req.body?.territory_type ? String(req.body.territory_type).trim().slice(0, 80) : null,
                startsAtDate.toISOString(),
                req.body?.local_time_label ? String(req.body.local_time_label).trim().slice(0, 160) : null,
                JSON.stringify(offsets),
                req.body?.note ? String(req.body.note).trim().slice(0, 1000) : null,
                req.body?.discord_channel_label ? String(req.body.discord_channel_label).trim().slice(0, 120) : null,
                discordGuildId,
                discordChannelId,
                discordWebhookUrl,
                discordDeliveryMode,
            );

            const reminderId = Number(result.lastInsertRowid);
            const insertDelivery = db.prepare(`
                INSERT INTO stfc_territory_reminder_deliveries (reminder_id, offset_minutes, due_at)
                VALUES (?, ?, ?)
            `);
            for (const offset of offsets) {
                insertDelivery.run(reminderId, offset, new Date(startsAtDate.getTime() - offset * 60_000).toISOString());
            }
            return reminderId;
        });

        const reminderId = create();

        res.status(201).json({
            ok: true,
            reminder_id: reminderId,
            reminder_offsets: offsets,
            discord_delivery_mode: discordDeliveryMode,
            has_discord_webhook: !!discordWebhookUrl,
            discord_guild_id: discordGuildId,
            discord_channel_id: discordChannelId,
        });
    });

    app.post("/territory/reminders/:id/publish-discord", requireApiClient, async (req, res) => {
        const id = Number(req.params.id);
        if (!Number.isFinite(id)) {
            res.status(400).json({ error: "Invalid reminder id" });
            return;
        }
        const scope = reminderScopeWhere(res.locals.apiClient as ApiClient | undefined);
        const row = db.prepare(`
            SELECT *
            FROM stfc_territory_reminders
            WHERE reminder_id = ? AND ${scope.sql}
        `).get(id, ...scope.params) as any;
        if (!row) {
            res.status(404).json({ error: "Reminder not found" });
            return;
        }
        if (!String(row.discord_webhook_url ?? "").trim() && !territoryDiscordWebhookUrl()) {
            res.status(400).json({ error: "No Discord webhook is saved for this reminder." });
            return;
        }
        const result = await publishTerritoryReminderToDiscord(row);
        res.status(result.ok ? 200 : 502).json(result);
    });

    app.get("/territory/reminders/due", requireApiClient, (req, res) => {
        rollForwardWeeklyTerritoryReminders();
        const limit = Math.max(1, Math.min(Number(req.query.limit ?? 20), 100));
        const scope = reminderScopeWhere(res.locals.apiClient as ApiClient | undefined);
        const discordGuildId = cleanDiscordSnowflake(req.query.guild_id ?? req.query.discord_guild_id);
        const discordChannelId = cleanDiscordSnowflake(req.query.channel_id ?? req.query.discord_channel_id);
        const destinationWhere: string[] = [];
        const destinationParams: any[] = [];
        if (discordGuildId) {
            destinationWhere.push("r.discord_guild_id = ?");
            destinationParams.push(discordGuildId);
        }
        if (discordChannelId) {
            destinationWhere.push("r.discord_channel_id = ?");
            destinationParams.push(discordChannelId);
        }
        const rows = db.prepare(`
            SELECT
                r.reminder_id, r.alliance_id, r.created_by, r.zone_number, r.system_name, r.system_id,
                r.territory_name, r.territory_type, r.starts_at, r.local_time_label,
                r.reminder_offsets_json, r.note, r.discord_channel_label,
                r.discord_guild_id, r.discord_channel_id, r.status,
                d.offset_minutes, d.due_at, d.attempts
            FROM stfc_territory_reminder_deliveries d
            JOIN stfc_territory_reminders r ON r.reminder_id = d.reminder_id
            WHERE COALESCE(d.swatbot_posted_at, d.posted_at) IS NULL
              AND datetime(d.due_at) <= datetime('now')
              AND datetime(r.starts_at) >= datetime('now', '-2 hours')
              AND d.attempts < 5
              AND r.status IN ('scheduled', 'posted')
              AND COALESCE(r.discord_delivery_mode, 'swatbot') IN ('swatbot', 'both')
              AND ${scope.sql}
              ${destinationWhere.length ? `AND ${destinationWhere.join(" AND ")}` : ""}
            ORDER BY datetime(d.due_at) ASC
            LIMIT ?
        `).all(...scope.params, ...destinationParams, limit) as any[];

        res.json({
            count: rows.length,
            due: rows.map((row) => ({
                ...row,
                reminder_offsets: parseReminderOffsetsJson(row.reminder_offsets_json),
                reminder_offsets_json: undefined,
            })),
        });
    });

    app.post("/territory/reminders/:id/deliveries/:offset/mark-sent", requireApiClient, (req, res) => {
        const id = Number(req.params.id);
        const offset = Number(req.params.offset);
        if (!Number.isFinite(id) || !Number.isFinite(offset)) {
            res.status(400).json({ error: "Invalid reminder id or offset" });
            return;
        }

        const scope = reminderScopeWhere(res.locals.apiClient as ApiClient | undefined);
        const result = db.prepare(`
            UPDATE stfc_territory_reminder_deliveries
            SET swatbot_posted_at = CURRENT_TIMESTAMP,
                posted_at = COALESCE(posted_at, CURRENT_TIMESTAMP),
                attempts = attempts + 1,
                last_error = NULL,
                updated_at = CURRENT_TIMESTAMP
            WHERE reminder_id = ?
              AND offset_minutes = ?
              AND EXISTS (
                  SELECT 1
                  FROM stfc_territory_reminders r
                  WHERE r.reminder_id = stfc_territory_reminder_deliveries.reminder_id
                    AND ${scope.sql}
              )
        `).run(id, offset, ...scope.params);

        if (!result.changes) {
            res.status(404).json({ error: "Delivery not found" });
            return;
        }

        db.prepare(`
            UPDATE stfc_territory_reminders
            SET posted_discord_at = COALESCE(posted_discord_at, CURRENT_TIMESTAMP),
                updated_at = CURRENT_TIMESTAMP
            WHERE reminder_id = ?
        `).run(id);

        maybeScheduleNextWeeklyReminder(id);

        res.json({ ok: true, reminder_id: id, offset_minutes: offset });
    });

    app.post("/territory/reminders/:id/deliveries/:offset/mark-error", requireApiClient, (req, res) => {
        const id = Number(req.params.id);
        const offset = Number(req.params.offset);
        if (!Number.isFinite(id) || !Number.isFinite(offset)) {
            res.status(400).json({ error: "Invalid reminder id or offset" });
            return;
        }

        const message = String(req.body?.error ?? "SwatBot delivery failed").slice(0, 1000);
        const scope = reminderScopeWhere(res.locals.apiClient as ApiClient | undefined);
        const result = db.prepare(`
            UPDATE stfc_territory_reminder_deliveries
            SET attempts = attempts + 1,
                last_error = ?,
                updated_at = CURRENT_TIMESTAMP
            WHERE reminder_id = ?
              AND offset_minutes = ?
              AND EXISTS (
                  SELECT 1
                  FROM stfc_territory_reminders r
                  WHERE r.reminder_id = stfc_territory_reminder_deliveries.reminder_id
                    AND ${scope.sql}
              )
        `).run(message, id, offset, ...scope.params);

        if (!result.changes) {
            res.status(404).json({ error: "Delivery not found" });
            return;
        }

        db.prepare(`
            UPDATE stfc_territory_reminders
            SET last_error = ?, updated_at = CURRENT_TIMESTAMP
            WHERE reminder_id = ?
        `).run(message, id);

        res.json({ ok: true, reminder_id: id, offset_minutes: offset });
    });

    app.delete("/territory/reminders/:id", requireApiClient, (req, res) => {
        const id = Number(req.params.id);
        if (!Number.isFinite(id)) {
            res.status(400).json({ error: "Invalid reminder id" });
            return;
        }

        const scope = reminderScopeWhere(res.locals.apiClient as ApiClient | undefined);
        const result = db.prepare(`
            DELETE FROM stfc_territory_reminders
            WHERE reminder_id = ? AND ${scope.sql}
        `).run(id, ...scope.params);

        if (!result.changes) {
            res.status(404).json({ error: "Reminder not found" });
            return;
        }

        res.json({ ok: true, deleted: id });
    });

    app.get("/quick-scans/service-status", requireApiClient, (_req, res) => {
        res.json({ ok: true, quick_scan: quickScanServiceSettings(res.locals.apiClient as ApiClient | undefined) });
    });

    app.post("/quick-scans/service-status", requireApiClient, (req, res) => {
        const client = res.locals.apiClient as ApiClient | undefined;
        const current = quickScanServiceSettings(client);
        if (!current.can_manage) {
            res.status(403).json({ error: "This token cannot manage quickscan service settings", quick_scan: current });
            return;
        }

        if (req.body?.enabled !== undefined) {
            setSettingValue("quick_scan_service_enabled", req.body.enabled ? "1" : "0");
        }
        if (req.body?.require_token !== undefined) {
            setSettingValue("quick_scan_require_token", req.body.require_token ? "1" : "0");
        }
        if (req.body?.allowed_alliance_id !== undefined) {
            const allowedAllianceId = String(req.body.allowed_alliance_id ?? "").trim().slice(0, 80);
            setSettingValue("quick_scan_allowed_alliance_id", allowedAllianceId || null);
        }
        if (req.body?.allowed_api_client_id !== undefined) {
            const allowedApiClientId = Number(req.body.allowed_api_client_id);
            setSettingValue(
                "quick_scan_allowed_api_client_id",
                Number.isFinite(allowedApiClientId) && allowedApiClientId > 0 ? String(Math.floor(allowedApiClientId)) : null,
            );
        }

        res.json({ ok: true, quick_scan: quickScanServiceSettings(client) });
    });

    app.get("/quick-scans", requireQuickScanReadClient, (req, res) => {
        const gate = quickScanAccess(res.locals.apiClient as ApiClient | undefined);
        if (!gate.ok) {
            res.status(gate.status).json({ error: gate.error, quick_scan: gate.settings });
            return;
        }

        const limit = Math.max(1, Math.min(Number(req.query.limit ?? 50), 200));
        const rows = db.prepare(`
            SELECT scan_id, source, player_id, player_name, scan_type, level,
                   owner_user_id, owner_id, owner_name, owner_level, owner_alliance_id,
                   num_drydocks, num_defence_platforms, current_shield_hp, max_shield_hp,
                   current_hp, max_hp, resources_json, shield_triggered_on, shield_expiry_time,
                   ceasefire_broken_at, decoded_json, raw_json, created_at, updated_at
            FROM stfc_quick_scans
            ORDER BY updated_at DESC, created_at DESC
            LIMIT ?
        `).all(limit) as any[];

        res.json({
            count: rows.length,
            quick_scan: gate.settings,
            scans: rows.map(quickScanRow),
        });
    });

    app.get("/parser/diagnostics", requireApiClient, (req, res) => {
        try {
            const scope = eventAllianceScope("e", res.locals.apiClient as ApiClient | undefined);
            const params = scope.params;
            const scopedCount = (sql: string) => (db.prepare(sql).get(...params) as any)?.count ?? 0;
            const unscopedCount = (sql: string) => (db.prepare(sql).get() as any)?.count ?? 0;
            const count = (unscopedSql: string, scopedSql: string) => scope.sql ? scopedCount(scopedSql) : unscopedCount(unscopedSql);

            const sourceEvents = count(
                `SELECT COUNT(*) AS count FROM stfc_events`,
                `SELECT COUNT(*) AS count FROM stfc_events e WHERE 1 = 1 ${scope.sql}`,
            );
            const parsedBattles = count(
                `SELECT COUNT(*) AS count FROM stfc_parsed_battles`,
                `SELECT COUNT(*) AS count FROM stfc_parsed_battles pb JOIN stfc_events e ON e.id = pb.event_id WHERE 1 = 1 ${scope.sql}`,
            );
            const totals = {
                source_events: sourceEvents,
                parsed_battles: parsedBattles,
                parse_errors: count(
                    `SELECT COUNT(*) AS count FROM stfc_parsed_battles WHERE NULLIF(TRIM(COALESCE(parse_error, '')), '') IS NOT NULL`,
                    `SELECT COUNT(*) AS count FROM stfc_parsed_battles pb JOIN stfc_events e ON e.id = pb.event_id WHERE NULLIF(TRIM(COALESCE(pb.parse_error, '')), '') IS NOT NULL ${scope.sql}`,
                ),
                unparsed_events: Math.max(0, Number(sourceEvents) - Number(parsedBattles)),
                parsed_ships: count(
                    `SELECT COUNT(*) AS count FROM stfc_parsed_ships`,
                    `SELECT COUNT(*) AS count FROM stfc_parsed_ships ps JOIN stfc_events e ON e.id = ps.event_id WHERE 1 = 1 ${scope.sql}`,
                ),
                parsed_officers: count(
                    `SELECT COUNT(*) AS count FROM stfc_parsed_officers`,
                    `SELECT COUNT(*) AS count FROM stfc_parsed_officers po JOIN stfc_events e ON e.id = po.event_id WHERE 1 = 1 ${scope.sql}`,
                ),
                csv_imports: unscopedCount(`SELECT COUNT(*) AS count FROM stfc_csv_battle_imports`),
            };

            const recentSampleSql = scope.sql
                ? `SELECT pb.event_id FROM stfc_parsed_battles pb JOIN stfc_events e ON e.id = pb.event_id WHERE 1 = 1 ${scope.sql} ORDER BY pb.event_id DESC LIMIT 250`
                : `SELECT event_id FROM stfc_parsed_battles ORDER BY event_id DESC LIMIT 250`;
            const sampleIds = (db.prepare(recentSampleSql).all(...params) as any[]).map((row) => Number(row.event_id)).filter(Number.isFinite);
            const samplePlaceholders = sampleIds.length ? sampleIds.map(() => "?").join(",") : "NULL";
            const sampleCount = (sql: string) => sampleIds.length ? (db.prepare(sql).get(...sampleIds) as any)?.count ?? 0 : 0;

            const unknowns = {
                sample_battles_checked: sampleIds.length,
                missing_ship_name: sampleCount(`SELECT COUNT(*) AS count FROM stfc_parsed_ships WHERE event_id IN (${samplePlaceholders}) AND NULLIF(TRIM(COALESCE(ship_name, '')), '') IS NULL`),
                missing_display_name: sampleCount(`SELECT COUNT(*) AS count FROM stfc_parsed_ships WHERE event_id IN (${samplePlaceholders}) AND NULLIF(TRIM(COALESCE(display_name, player_name, '')), '') IS NULL`),
                missing_officer_name: sampleCount(`SELECT COUNT(*) AS count FROM stfc_parsed_officers WHERE event_id IN (${samplePlaceholders}) AND officer_id IS NOT NULL AND NULLIF(TRIM(COALESCE(officer_name, '')), '') IS NULL`),
                missing_target_name: sampleCount(`SELECT COUNT(*) AS count FROM stfc_parsed_battle_targets WHERE event_id IN (${samplePlaceholders}) AND NULLIF(TRIM(COALESCE(parsed_name, '')), '') IS NULL`),
            };

            const recentErrors = db.prepare(`
                SELECT pb.event_id, pb.battle_time, pb.battle_id, pb.parse_error
                FROM stfc_parsed_battles pb
                JOIN stfc_events e ON e.id = pb.event_id
                WHERE NULLIF(TRIM(COALESCE(pb.parse_error, '')), '') IS NOT NULL
                ${scope.sql}
                ORDER BY pb.event_id DESC
                LIMIT 25
            `).all(...params) as any[];

            const recentUnparsed = db.prepare(`
                SELECT e.id, e.timestamp, e.battle_id, e.source
                FROM stfc_events e
                WHERE e.id NOT IN (SELECT event_id FROM stfc_parsed_battles)
                ${scope.sql}
                ORDER BY e.id DESC
                LIMIT 25
            `).all(...params) as any[];

            const parseVersions = db.prepare(`
                SELECT COALESCE(NULLIF(TRIM(parse_version), ''), 'unknown') AS parse_version, COUNT(*) AS battles
                FROM stfc_parsed_battles pb
                ${scope.sql ? `JOIN stfc_events e ON e.id = pb.event_id WHERE 1 = 1 ${scope.sql}` : ""}
                GROUP BY COALESCE(NULLIF(TRIM(parse_version), ''), 'unknown')
                ORDER BY battles DESC
                LIMIT 12
            `).all(...params) as any[];

            const quality = sampleIds.length ? db.prepare(`
                SELECT
                    COUNT(*) AS sampled_battles,
                    SUM(CASE WHEN rounds IS NULL OR rounds <= 1 THEN 1 ELSE 0 END) AS short_or_missing_rounds,
                    SUM(CASE WHEN attacks IS NULL OR attacks <= 0 THEN 1 ELSE 0 END) AS missing_attacks,
                    SUM(CASE WHEN battle_id IS NULL THEN 1 ELSE 0 END) AS missing_battle_id
                FROM stfc_parsed_battles
                WHERE event_id IN (${samplePlaceholders})
            `).get(...sampleIds) as any : {
                sampled_battles: 0,
                short_or_missing_rounds: 0,
                missing_attacks: 0,
                missing_battle_id: 0,
            };

            res.json({
                totals,
                unknowns,
                quality,
                parse_versions: parseVersions,
                recent_errors: recentErrors,
                recent_unparsed: recentUnparsed,
                generated_at: new Date().toISOString(),
            });
        } catch (err) {
            console.error("Parser diagnostics failed:", err);
            res.status(500).json({ error: "Failed to build parser diagnostics" });
        }
    });

    app.post("/battle-csv/parse", (req, res) => {
        try {
            const fileName = String(req.body?.file_name ?? req.body?.filename ?? "battle.csv");
            const text = String(req.body?.text ?? req.body?.csv ?? "");
            if (!text.trim()) {
                return res.status(400).json({ error: "CSV text is required" });
            }

            const parsed = parseBattleCsv(text, fileName);
            res.json({
                ok: true,
                battle: parsed,
            });
        } catch (err) {
            console.error("CSV battle parse failed:", err);
            res.status(400).json({ error: err instanceof Error ? err.message : "Failed to parse CSV battle" });
        }
    });

    app.post("/battle-csv/import", requireApiClient, (req, res) => {
        try {
            const files = Array.isArray(req.body?.files)
                ? req.body.files
                : [{ file_name: req.body?.file_name ?? req.body?.filename ?? "battle.csv", text: req.body?.text ?? req.body?.csv }];
            const results = files
                .filter((file: any) => String(file?.text ?? "").trim())
                .map((file: any) => saveCsvBattleImport(String(file.file_name ?? file.filename ?? "battle.csv"), String(file.text ?? ""), res.locals.apiClient as ApiClient | undefined));

            res.json({
                ok: results.every((result) => result.ok),
                count: results.length,
                inserted: results.filter((result) => result.inserted).length,
                duplicates: results.filter((result) => result.duplicate).length,
                results,
            });
        } catch (err) {
            console.error("CSV battle import failed:", err);
            res.status(400).json({ error: err instanceof Error ? err.message : "Failed to import CSV battle" });
        }
    });

    app.get("/battle-csv/imports", requireApiClient, (req, res) => {
        try {
            const limit = Math.max(1, Math.min(Number(req.query.limit ?? 50), 250));
            const search = typeof req.query.search === "string" ? req.query.search.trim() : "";
            const where: string[] = [];
            const params: any[] = [];
            if (search) {
                where.push(`(
                    COALESCE(player_name, '') LIKE ?
                    OR COALESCE(target_name, '') LIKE ?
                    OR COALESCE(ship_name, '') LIKE ?
                    OR COALESCE(captain, '') LIKE ?
                    OR COALESCE(bridge_officers, '') LIKE ?
                    OR COALESCE(below_deck_officers, '') LIKE ?
                )`);
                const like = `%${search}%`;
                params.push(like, like, like, like, like, like);
            }
            const rows = db.prepare(`
                SELECT *
                FROM stfc_csv_battle_imports
                ${where.length ? `WHERE ${where.join(" AND ")}` : ""}
                ORDER BY created_at DESC, import_id DESC
                LIMIT ?
            `).all(...params, limit) as any[];
            res.json({ count: rows.length, imports: rows.map(csvImportRow) });
        } catch (err) {
            console.error("CSV import list failed:", err);
            res.status(500).json({ error: "Failed to load CSV imports" });
        }
    });

    app.get("/battle-compare", requireApiClient, (req, res) => {
        try {
            const ids = splitIdList(req.query.ids);
            if (ids.length < 2) {
                return res.status(400).json({ error: "Supply at least two battle ids in ?ids=123,456" });
            }
            const scope = eventAllianceScope("e", res.locals.apiClient as ApiClient | undefined);
            const placeholders = ids.map(() => "?").join(",");

            const rows = db.prepare(`
                SELECT
                    cb.event_id,
                    cb.battle_id,
                    cb.battle_time,
                    cb.player_name,
                    cb.display_name,
                    cb.ship_name,
                    cb.ship_level,
                    cb.fleet_grade,
                    cb.battle_type,
                    cb.encounter_family,
                    cb.target_family,
                    cb.solo_or_group,
                    cb.opponent_name,
                    cb.opponent_ship_name,
                    cb.opponent_ship_level,
                    cb.captain_name,
                    cb.bridge_crew,
                    cb.below_deck_crew,
                    cb.rounds,
                    cb.attacks_dealt,
                    cb.attacks_taken,
                    cb.damage_dealt_actual,
                    cb.damage_taken_actual,
                    cb.damage_dealt_per_round,
                    cb.damage_taken_per_round,
                    cb.damage_exchange_ratio,
                    cb.avg_overall_mitigation_pct,
                    cb.avg_std_mitigation_pct,
                    cb.avg_iso_mitigation_pct,
                    cb.avg_apex_mitigation_pct,
                    cb.crit_rate_dealt,
                    cb.crit_rate_taken,
                    cb.hull_repair_per_round,
                    cb.net_hull_damage_after_repairs,
                    cb.encounter_score,
                    cb.score_basis
                FROM stfc_encounter_scored_battles cb
                JOIN stfc_events e ON e.id = cb.event_id
                WHERE cb.event_id IN (${placeholders})
                  AND (cb.side = 'initiator' OR cb.side IS NULL)
                  ${scope.sql}
                ORDER BY cb.battle_time DESC, cb.event_id DESC
            `).all(...ids, ...scope.params) as any[];

            const eventRows = db.prepare(`
                SELECT
                    event_id,
                    COUNT(*) AS parsed_events,
                    SUM(CASE WHEN verb = 'attack' THEN 1 ELSE 0 END) AS attacks,
                    SUM(CASE WHEN verb = 'hull_repair' THEN 1 ELSE 0 END) AS repairs,
                    SUM(CASE WHEN officer_id IS NOT NULL OR officer_name IS NOT NULL THEN 1 ELSE 0 END) AS officer_events
                FROM stfc_parsed_events
                WHERE event_id IN (${placeholders})
                GROUP BY event_id
            `).all(...ids) as any[];
            const eventSummary = new Map(eventRows.map((row) => [Number(row.event_id), row]));

            const officerRows = db.prepare(`
                SELECT event_id, COALESCE(officer_name, 'Unknown officer') AS officer_name, COALESCE(ability_name, verb, 'ability') AS ability_name, COUNT(*) AS triggers
                FROM stfc_parsed_events
                WHERE event_id IN (${placeholders})
                  AND (officer_id IS NOT NULL OR officer_name IS NOT NULL)
                GROUP BY event_id, COALESCE(officer_name, 'Unknown officer'), COALESCE(ability_name, verb, 'ability')
                ORDER BY event_id, triggers DESC
            `).all(...ids) as any[];

            const battles = rows.map((row) => ({
                ...row,
                parsed_event_summary: eventSummary.get(Number(row.event_id)) ?? null,
                top_officer_events: officerRows.filter((officer) => Number(officer.event_id) === Number(row.event_id)).slice(0, 8),
            }));

            const metrics = [
                "rounds",
                "damage_dealt_per_round",
                "damage_taken_per_round",
                "damage_exchange_ratio",
                "avg_overall_mitigation_pct",
                "crit_rate_dealt",
                "hull_repair_per_round",
                "net_hull_damage_after_repairs",
                "encounter_score",
            ];

            res.json({
                count: battles.length,
                requested_ids: ids,
                missing_ids: ids.filter((id) => !battles.some((battle) => Number(battle.event_id) === id)),
                battles,
                averages: Object.fromEntries(metrics.map((metric) => [metric, avgNumber(battles.map((battle) => battle[metric]))])),
                spreads: Object.fromEntries(metrics.map((metric) => [metric, compareMetric(battles, metric)])),
            });
        } catch (err) {
            console.error("Battle compare failed:", err);
            res.status(500).json({ error: "Failed to compare battles" });
        }
    });

    app.get("/public/ai-assist/options", async (_req, res) => {
        try {
            const ships = await readAnalytics(`
                SELECT
                    cb.ship_name AS name,
                    COUNT(*) AS battles,
                    MAX(cb.ship_level) AS max_level,
                    MAX(cb.battle_time) AS latest_seen
                FROM ${SCORE_CACHE} cb
                WHERE cb.event_id IN (${sharedUploads}) AND cb.side = 'initiator'
                  AND NULLIF(TRIM(COALESCE(cb.ship_name, '')), '') IS NOT NULL
                GROUP BY cb.ship_name
                ORDER BY battles DESC, latest_seen DESC
                LIMIT 250
            `);

            const targets = await readAnalytics(`
                SELECT
                    COALESCE(NULLIF(TRIM(cb.target_family), ''), NULLIF(TRIM(cb.opponent_ship_name), ''), NULLIF(TRIM(cb.opponent_name), '')) AS name,
                    COUNT(*) AS battles,
                    MAX(cb.opponent_ship_level) AS max_level,
                    MAX(cb.battle_time) AS latest_seen
                FROM ${SCORE_CACHE} cb
                WHERE cb.event_id IN (${sharedUploads}) AND cb.side = 'initiator'
                  AND COALESCE(NULLIF(TRIM(cb.target_family), ''), NULLIF(TRIM(cb.opponent_ship_name), ''), NULLIF(TRIM(cb.opponent_name), '')) IS NOT NULL
                GROUP BY COALESCE(NULLIF(TRIM(cb.target_family), ''), NULLIF(TRIM(cb.opponent_ship_name), ''), NULLIF(TRIM(cb.opponent_name), ''))
                ORDER BY battles DESC, latest_seen DESC
                LIMIT 500
            `);

            const decorate = (row: any) => ({
                ...row,
                label: `${row.name}${row.max_level ? ` L${row.max_level}` : ""} (${row.battles} battles)`,
            });

            res.json({
                ships: ships.map(decorate),
                targets: targets.map(decorate),
                generated_at: new Date().toISOString(),
            });
        } catch (err) {
            console.error("Public AI Assist options failed:", err);
            res.status(500).json({ error: "Failed to load public AI Assist options" });
        }
    });

    app.get("/public/ai-assist/observed", async (req, res) => {
        try {
            const limit = Math.max(1, Math.min(Number(req.query.limit ?? 12), 25));
            const days = Math.max(0, Math.min(Number(req.query.days ?? 30), 365));
            const encounter = typeof req.query.encounter === "string" ? req.query.encounter.trim() : "";
            const player = typeof req.query.player === "string" ? req.query.player.trim() : "";
            const ship = typeof req.query.ship === "string" ? req.query.ship.trim() : "";
            const target = typeof req.query.target === "string" ? req.query.target.trim() : "";

            const where: string[] = [
                "cb.side = 'initiator'",
                "cb.rounds IS NOT NULL",
                "cb.rounds > 0",
                "NULLIF(TRIM(COALESCE(cb.ship_name, '')), '') IS NOT NULL",
                "NULLIF(TRIM(COALESCE(cb.captain_name, '')), '') IS NOT NULL",
                "NULLIF(TRIM(COALESCE(cb.bridge_crew, '')), '') IS NOT NULL",
            ];
            const params: any[] = [];

            if (days > 0) {
                where.push("datetime(cb.battle_time) >= datetime('now', ?)");
                params.push(`-${days} days`);
            }
            if (encounter && encounter !== "all") {
                const encounterFilter = encounter === "solo-armada" ? "armada" : encounter;
                where.push("(cb.battle_type = ? OR cb.encounter_family = ? OR cb.solo_or_group = ?)");
                params.push(encounterFilter, encounterFilter, encounter);
            }
            if (player) {
                where.push("COALESCE(cb.player_name, cb.display_name, cb.player_id, '') LIKE ?");
                params.push(`%${player}%`);
            }
            if (ship) {
                where.push("COALESCE(cb.ship_name, '') LIKE ?");
                params.push(`%${ship}%`);
            }
            if (target) {
                where.push(`(
                    COALESCE(cb.target_family, '') LIKE ?
                    OR COALESCE(cb.opponent_ship_name, '') LIKE ?
                    OR COALESCE(cb.opponent_name, '') LIKE ?
                )`);
                const like = `%${target}%`;
                params.push(like, like, like);
            }

            const rows = await readAnalytics(`
                SELECT
                    cb.battle_type AS encounter_type,
                    cb.encounter_family,
                    cb.target_family,
                    cb.solo_or_group,
                    cb.ship_name,
                    cb.ship_level,
                    cb.fleet_grade,
                    cb.opponent_name,
                    cb.opponent_ship_name,
                    cb.opponent_ship_level AS target_level,
                    cb.captain_name AS captain,
                    cb.bridge_crew AS bridge_officers,
                    cb.below_deck_crew AS below_deck_officers,
                    COUNT(*) AS battles,
                    COUNT(DISTINCT COALESCE(cb.player_id, cb.player_name, cb.display_name)) AS player_count,
                    MIN(cb.battle_time) AS first_seen,
                    MAX(cb.battle_time) AS last_seen,
                    AVG(cb.rounds) AS avg_rounds,
                    AVG(cb.damage_dealt_per_round) AS avg_damage_dealt_per_round,
                    AVG(cb.damage_taken_per_round) AS avg_damage_taken_per_round,
                    AVG(cb.damage_exchange_ratio) AS avg_damage_exchange_ratio,
                    AVG(cb.avg_overall_mitigation_pct) AS avg_overall_mitigation_pct,
                    AVG(cb.crit_rate_dealt) AS avg_crit_rate_dealt,
                    AVG(cb.hull_repair_per_round) AS avg_hull_repair_per_round,
                    AVG(cb.net_hull_damage_after_repairs) AS avg_net_hull_damage_after_repairs,
                    AVG(cb.encounter_score) AS avg_encounter_score,
                    MAX(cb.score_basis) AS score_basis
                FROM ${SCORE_CACHE} cb
                WHERE cb.event_id IN (${sharedUploads}) AND ${where.join(" AND ")}
                GROUP BY
                    cb.battle_type,
                    cb.encounter_family,
                    cb.target_family,
                    cb.solo_or_group,
                    cb.ship_name,
                    cb.ship_level,
                    cb.fleet_grade,
                    cb.opponent_name,
                    cb.opponent_ship_name,
                    cb.opponent_ship_level,
                    cb.captain_name,
                    cb.bridge_crew,
                    cb.below_deck_crew
                ORDER BY avg_encounter_score DESC, battles DESC, last_seen DESC
                LIMIT ?
            `, [...params, limit]);

            res.json({
                count: rows.length,
                window_days: days,
                filters: { player, ship, target, encounter: encounter || "all" },
                results: rows,
            });
        } catch (err) {
            console.error("Public AI Assist observed context failed:", err);
            res.status(500).json({ error: "Failed to load public AI Assist observed context" });
        }
    });

    app.get("/stats/crew-results", requireApiClient, analyticsRoute(async (req, res) => {
        const limit = Math.max(1, Math.min(Number(req.query.limit ?? 100), 500));
        const days = Math.max(0, Math.min(Number(req.query.days ?? 0), 365));
        const includeSamples = String(req.query.include_samples ?? "") === "1";
        const encounter = typeof req.query.encounter === "string" ? req.query.encounter.trim() : "";
        const target = typeof req.query.target === "string" ? req.query.target.trim() : "";
        const ship = typeof req.query.ship === "string" ? req.query.ship.trim() : "";
        const search = typeof req.query.search === "string" ? req.query.search.trim() : "";
        const apiClient = res.locals.apiClient as ApiClient | undefined;
        const personal = String(req.query.personal ?? "true").toLowerCase() !== "false";
        const scope = eventAllianceScope("e", apiClient);
        const analysisScope = parsedAnalysisScope(apiClient,days);
        const cachedAccess = analysisAccess(apiClient);

        const where: string[] = [
            "cb.rounds IS NOT NULL",
            "cb.rounds > 0",
            "cb.ship_name IS NOT NULL",
            "NULLIF(TRIM(COALESCE(cb.captain_name, '')), '') IS NOT NULL",
            "NULLIF(TRIM(COALESCE(cb.bridge_crew, '')), '') IS NOT NULL",
        ];
        const params: any[] = [];

        if (scope.sql) {
            where.push(`cb.event_id IN (${cachedAccess.sql})`);
            params.push(...cachedAccess.params);
        }
        if (personal && apiClient?.player_id) {
            where.push("COALESCE(cb.player_id, '') = ?");
            params.push(apiClient.player_id);
        } else if (personal && apiClient?.display_name) {
            where.push("lower(COALESCE(cb.player_name, cb.display_name, '')) LIKE ?");
            params.push(`%${apiClient.display_name.toLowerCase()}%`);
        }
        if (days > 0) {
            where.push("datetime(cb.battle_time) >= datetime('now', ?)");
            params.push(`-${days} days`);
        }

        if (encounter && encounter !== "all") {
            where.push("(cb.battle_type = ? OR cb.encounter_family = ?)");
            params.push(encounter, encounter);
        }
        if (target) {
            where.push("cb.target_family LIKE ?");
            params.push(`%${target}%`);
        }
        if (ship) {
            where.push("cb.ship_name LIKE ?");
            params.push(`%${ship}%`);
        }
        if (search) {
            where.push(`(
                COALESCE(cb.ship_name, '') LIKE ?
                OR COALESCE(cb.target_family, '') LIKE ?
                OR COALESCE(cb.captain_name, '') LIKE ?
                OR COALESCE(cb.bridge_crew, '') LIKE ?
                OR COALESCE(cb.opponent_name, '') LIKE ?
                OR COALESCE(cb.opponent_ship_name, '') LIKE ?
            )`);
            const like = `%${search}%`;
            params.push(like, like, like, like, like, like);
        }

        const rows = await readAnalytics(`
            SELECT
                cb.comparison_key,
                cb.battle_type AS encounter_type,
                cb.battle_type,
                cb.encounter_family,
                cb.target_family,
                cb.solo_or_group,
                cb.ship_name,
                cb.ship_level,
                cb.fleet_grade,
                cb.opponent_name,
                cb.opponent_ship_name,
                cb.opponent_ship_level,
                cb.captain_name AS captain,
                cb.bridge_crew AS bridge_officers,
                cb.below_deck_crew AS below_deck_officers,
                COUNT(*) AS battles,
                COUNT(DISTINCT cb.player_id) AS player_count,
                MIN(cb.battle_time) AS first_seen,
                MAX(cb.battle_time) AS last_seen,
                AVG(cb.rounds) AS avg_rounds,
                AVG(cb.damage_dealt_per_round) AS avg_damage_dealt_per_round,
                AVG(cb.damage_taken_per_round) AS avg_damage_taken_per_round,
                AVG(cb.damage_dealt_per_attack) AS avg_damage_dealt_per_attack,
                AVG(cb.damage_taken_per_attack) AS avg_damage_taken_per_attack,
                AVG(cb.damage_exchange_ratio) AS avg_damage_exchange_ratio,
                AVG(cb.avg_overall_mitigation_pct) AS avg_overall_mitigation_pct,
                AVG(cb.avg_std_mitigation_pct) AS avg_std_mitigation_pct,
                AVG(cb.avg_iso_mitigation_pct) AS avg_iso_mitigation_pct,
                AVG(cb.avg_apex_mitigation_pct) AS avg_apex_mitigation_pct,
                AVG(cb.crit_rate_dealt) AS avg_crit_rate_dealt,
                AVG(cb.crit_rate_taken) AS avg_crit_rate_taken,
                AVG(cb.hull_repair_per_round) AS avg_hull_repair_per_round,
                AVG(cb.net_hull_damage_after_repairs) AS avg_net_hull_damage_after_repairs,
                AVG(cb.encounter_score) AS avg_encounter_score,
                MAX(cb.score_basis) AS score_basis
            FROM stfc_encounter_scored_battles cb
            WHERE ${where.join(" AND ")}
            GROUP BY
                cb.comparison_key,
                cb.battle_type,
                cb.encounter_family,
                cb.target_family,
                cb.solo_or_group,
                cb.ship_name,
                cb.ship_level,
                cb.fleet_grade,
                cb.opponent_name,
                cb.opponent_ship_name,
                cb.opponent_ship_level,
                cb.captain_name,
                cb.bridge_crew,
                cb.below_deck_crew
            ORDER BY avg_encounter_score DESC, battles DESC
            LIMIT ?
        `, [...params, limit], undefined, analysisScope);

        if (!includeSamples) {
            res.json({
                count: rows.length,
                window_days: days,
                results: rows.map((row) => ({ ...row, sample_event_ids: [] })),
            });
            return;
        }

        const sampleWhere = [
            "cb.comparison_key IS ?",
            "cb.battle_type IS ?",
            "cb.encounter_family IS ?",
            "cb.target_family IS ?",
            "cb.solo_or_group IS ?",
            "cb.ship_name IS ?",
            "cb.ship_level IS ?",
            "cb.fleet_grade IS ?",
            "cb.opponent_name IS ?",
            "cb.opponent_ship_name IS ?",
            "cb.opponent_ship_level IS ?",
            "cb.captain_name IS ?",
            "cb.bridge_crew IS ?",
            "cb.below_deck_crew IS ?",
        ];
        if (scope.sql) {
            sampleWhere.push(`cb.event_id IN (${cachedAccess.sql})`);
        }
        const sampleSql = `
            SELECT cb.event_id
            FROM stfc_encounter_scored_battles cb
            WHERE ${sampleWhere.join(" AND ")}
            ORDER BY cb.encounter_score DESC, cb.battle_time DESC, cb.event_id DESC
            LIMIT 5
        `;
        const sampleRows = await readAnalytics(sampleSql, [], rows.map(row => [
                row.comparison_key ?? null,
                row.battle_type ?? null,
                row.encounter_family ?? null,
                row.target_family ?? null,
                row.solo_or_group ?? null,
                row.ship_name ?? null,
                row.ship_level ?? null,
                row.fleet_grade ?? null,
                row.opponent_name ?? null,
                row.opponent_ship_name ?? null,
                row.opponent_ship_level ?? null,
                row.captain ?? null,
                row.bridge_officers ?? null,
                row.below_deck_officers ?? null,
                ...cachedAccess.params,
            ]), analysisScope);
        const results = rows.map((row,index) => ({...row,
            sample_event_ids:sampleRows[index].map((sample:any)=>sample.event_id)}));

        res.json({ count: results.length, window_days: days, results });
    }));

    app.get("/battle-runs", requireApiClient, analyticsRoute(async (req, res) => {
        const limit = Math.max(1, Math.min(Number(req.query.limit ?? 30), 200));
        const requestedRows = Number(req.query.rows ?? limit * 12);
        const rowLimit = Math.max(limit * 6, Math.min(Number.isFinite(requestedRows) ? requestedRows : limit * 12, 2000));
        const days = Math.max(0, Math.min(Number(req.query.days ?? 0), 365));
        const windowMinutes = Math.max(5, Math.min(Number(req.query.window_minutes ?? 90), 360));
        const encounter = typeof req.query.encounter === "string" ? req.query.encounter.trim() : "";
        const target = typeof req.query.target === "string" ? req.query.target.trim() : "";
        const ship = typeof req.query.ship === "string" ? req.query.ship.trim() : "";
        const search = typeof req.query.search === "string" ? req.query.search.trim() : "";
        const apiClient = res.locals.apiClient as ApiClient | undefined;
        const personal = String(req.query.personal ?? "true").toLowerCase() !== "false";
        const scope = eventAllianceScope("e", apiClient);

        const where: string[] = [
            "cb.rounds IS NOT NULL",
            "cb.rounds > 0",
            "cb.ship_name IS NOT NULL",
            "(cb.captain_name IS NOT NULL OR cb.bridge_crew IS NOT NULL)",
        ];
        const params: any[] = [];

        if (scope.sql) {
            const access=analysisAccess(apiClient);
            where.push(`cb.event_id IN (${access.sql})`);
            params.push(...access.params);
        }
        if (personal && apiClient?.player_id) {
            where.push("COALESCE(cb.player_id, '') = ?");
            params.push(apiClient.player_id);
        } else if (personal && apiClient?.display_name) {
            where.push("lower(COALESCE(cb.player_name, cb.display_name, '')) LIKE ?");
            params.push(`%${apiClient.display_name.toLowerCase()}%`);
        }
        if (days > 0) {
            where.push("datetime(cb.battle_time) >= datetime('now', ?)");
            params.push(`-${days} days`);
        }
        if (encounter && encounter !== "all") {
            where.push("(cb.battle_type = ? OR cb.encounter_family = ?)");
            params.push(encounter, encounter);
        }
        if (target) {
            where.push(`(
                COALESCE(cb.target_family, '') LIKE ?
                OR COALESCE(cb.opponent_name, '') LIKE ?
                OR COALESCE(cb.opponent_ship_name, '') LIKE ?
            )`);
            const like = `%${target}%`;
            params.push(like, like, like);
        }
        if (ship) {
            where.push("COALESCE(cb.ship_name, '') LIKE ?");
            params.push(`%${ship}%`);
        }
        if (search) {
            where.push(`(
                COALESCE(cb.player_name, '') LIKE ?
                OR COALESCE(cb.display_name, '') LIKE ?
                OR COALESCE(cb.ship_name, '') LIKE ?
                OR COALESCE(cb.target_family, '') LIKE ?
                OR COALESCE(cb.captain_name, '') LIKE ?
                OR COALESCE(cb.bridge_crew, '') LIKE ?
                OR COALESCE(cb.below_deck_crew, '') LIKE ?
            )`);
            const like = `%${search}%`;
            params.push(like, like, like, like, like, like, like);
        }

        const runScope = parsedAnalysisScope(apiClient,days);
        const rows = await readAnalytics(`
            SELECT
                cb.event_id,
                cb.battle_id,
                cb.battle_time,
                cb.side,
                cb.player_id,
                COALESCE(cb.player_name, cb.display_name, 'Unknown player') AS player_name,
                cb.ship_name,
                cb.ship_level,
                cb.fleet_grade,
                cb.battle_type,
                cb.encounter_family,
                cb.target_family,
                cb.solo_or_group,
                cb.opponent_name,
                cb.opponent_ship_name,
                cb.opponent_ship_level,
                cb.captain_name,
                cb.bridge_crew,
                cb.below_deck_crew,
                cb.forbidden_tech_rating,
                cb.raw_forbidden_tech_attr,
                cb.active_buffs_json,
                pc.forbidden_tech_json,
                pc.chaos_tech_json,
                pc.projectile_json,
                pc.profile_snapshot_age_days AS tech_snapshot_age_days,
                pc.profile_confidence AS tech_snapshot_confidence,
                cb.rounds,
                cb.attacks_dealt,
                cb.attacks_taken,
                cb.damage_dealt_actual,
                cb.damage_taken_actual,
                cb.damage_dealt_per_round,
                cb.damage_taken_per_round,
                cb.damage_exchange_ratio,
                cb.avg_overall_mitigation_pct,
                cb.avg_std_mitigation_pct,
                cb.avg_iso_mitigation_pct,
                cb.avg_apex_mitigation_pct,
                cb.crit_rate_dealt,
                cb.crit_rate_taken,
                cb.hull_repair_per_round,
                cb.net_hull_damage_after_repairs,
                cb.initial_hhp AS player_initial_hhp,
                cb.final_hhp AS player_final_hhp,
                cb.max_hhp AS player_max_hhp,
                cb.opponent_initial_hhp AS target_initial_hhp,
                cb.opponent_final_hhp AS target_final_hhp,
                cb.opponent_max_hhp AS target_max_hhp,
                CASE
                    WHEN cb.side = 'initiator' THEN bms.analytics_initiator_wins
                    WHEN bms.analytics_initiator_wins IS NULL THEN NULL
                    ELSE CASE WHEN bms.analytics_initiator_wins = 1 THEN 0 ELSE 1 END
                END AS analytics_ship_wins,
                cb.encounter_score,
                cb.score_basis
            FROM stfc_encounter_scored_battles cb
            LEFT JOIN stfc_battle_mcp_summary bms ON bms.event_id = cb.event_id
            LEFT JOIN stfc_battle_prediction_context pc
              ON pc.event_id = cb.event_id
             AND CAST(pc.ship_id AS TEXT) = CAST(cb.ship_id AS TEXT)
             AND COALESCE(pc.side, '') = COALESCE(cb.side, '')
            WHERE ${where.join(" AND ")}
            ORDER BY cb.battle_time DESC, cb.event_id DESC
            LIMIT ?
        `, [...params,rowLimit], undefined, runScope);

        const eventIds = [...new Set(rows.map((row) => Number(row.event_id)).filter((id) => Number.isFinite(id)))];
        const observedTechByEvent = new Map<number, { forbidden: Set<string>; chaos: Set<string> }>();
        if (eventIds.length) {
            const placeholders = eventIds.map(() => "?").join(",");
            const observedTechRows = await readAnalytics(`
                SELECT event_id, officer_id, officer_name, ability_id, ability_name, event_text
                FROM stfc_parsed_events
                WHERE event_id IN (${placeholders})
                  AND verb = 'ability'
                  AND (
                    lower(COALESCE(event_text, '')) LIKE '%forbidden tech%'
                    OR lower(COALESCE(event_text, '')) LIKE '%chaos tech%'
                  )
            `, eventIds);
            for (const techRow of observedTechRows) {
                const eventId = Number(techRow.event_id);
                const techName = cleanResolvedGameLabel(techRow.officer_name);
                if (!Number.isFinite(eventId) || !techName || techName.startsWith("Unknown ")) continue;
                const eventText = clean(techRow.event_text).toLowerCase();
                const tech = Number.isFinite(Number(techRow.officer_id))
                    ? (gameData as any)?.forbidden_tech?.[Number(techRow.officer_id)]
                    : null;
                const isChaosTech = Number(tech?.tech_type) === 1 || eventText.includes("chaos tech");
                const bucket = observedTechByEvent.get(eventId) ?? { forbidden: new Set<string>(), chaos: new Set<string>() };
                if (isChaosTech) bucket.chaos.add(`${techName} (observed fired)`);
                else bucket.forbidden.add(`${techName} (observed fired)`);
                observedTechByEvent.set(eventId, bucket);
            }
            for (const row of rows) {
                const observed = observedTechByEvent.get(Number(row.event_id));
                row.observed_forbidden_tech_json = observed?.forbidden.size ? JSON.stringify([...observed.forbidden]) : null;
                row.observed_chaos_tech_json = observed?.chaos.size ? JSON.stringify([...observed.chaos]) : null;
            }
        }

        function clean(value: any) {
            return String(value ?? "").trim();
        }
        function stableHash(value: string) {
            return createHash("sha1").update(value).digest("hex").slice(0, 12);
        }
        function compactRunMetric(value: unknown, digits = 1) {
            const n = Number(value);
            if (!Number.isFinite(n)) return "";
            const abs = Math.abs(n);
            if (abs >= 1_000_000_000_000) return `${(n / 1_000_000_000_000).toFixed(digits)}T`;
            if (abs >= 1_000_000_000) return `${(n / 1_000_000_000).toFixed(digits)}B`;
            if (abs >= 1_000_000) return `${(n / 1_000_000).toFixed(digits)}M`;
            if (abs >= 1_000) return `${(n / 1_000).toFixed(digits)}K`;
            return n.toFixed(abs < 10 ? digits : 0);
        }
        function parseJson(value: unknown) {
            if (value === null || value === undefined || value === "") return null;
            if (typeof value === "object") return value;
            try {
                return JSON.parse(String(value));
            } catch {
                return null;
            }
        }
        function pickName(item: any) {
            if (!item || typeof item !== "object") return clean(item);
            return clean(
                item.name
                ?? item.display_name
                ?? item.displayName
                ?? item.title
                ?? item.forbidden_tech_name
                ?? item.forbiddenTechName
                ?? item.forbidden_tech_label
                ?? item.forbiddenTechLabel
                ?? item.chaos_tech_name
                ?? item.chaosTechName
                ?? item.chaos_tech_label
                ?? item.chaosTechLabel
                ?? item.ct_name
                ?? item.ctName
                ?? item.ct_label
                ?? item.ctLabel
                ?? item.projectile_name
                ?? item.projectileName
                ?? item.consumable_name
                ?? item.item_name
                ?? item.item?.name
                ?? item.item?.display_name
                ?? item.item?.displayName
                ?? item.template?.name
                ?? item.template?.display_name
                ?? item.template?.displayName
                ?? "",
            );
        }
        function pickId(item: any) {
            if (!item || typeof item !== "object") return clean(item);
            return clean(
                item.id
                ?? item.entity_id
                ?? item.item_id
                ?? item.tech_id
                ?? item.techId
                ?? item.forbidden_tech_id
                ?? item.forbiddenTechId
                ?? item.chaos_tech_id
                ?? item.chaosTechId
                ?? item.ct_id
                ?? item.ctId
                ?? item.projectile_id
                ?? item.projectileId
                ?? item.loca_id
                ?? item.item?.id
                ?? "",
            );
        }
        function pickRank(item: any) {
            if (!item || typeof item !== "object") return "";
            const rank = item.rank ?? item.level ?? item.tier ?? item.grade ?? (Array.isArray(item.ranks) ? item.ranks[0] : undefined);
            const textRank = clean(rank);
            return textRank ? ` R${textRank}` : "";
        }
        function cleanResolvedGameLabel(value: unknown) {
            return clean(value)
                .replace(/\{[0-9]+(?::[^}]*)?\}/g, "")
                .replace(/\s+/g, " ")
                .replace(/\+\s*/g, "")
                .replace(/\(\s*\)/g, "")
                .trim();
        }
        function isBattleRelevantTimedBoost(label: string) {
            const text = label.toLowerCase();
            if (/\bmining\b|\bwarp\b|\bimpulse\b|\bbuild\b|\bresearch\b|\btreasury\b/.test(text)) return false;
            return /\bhostile\b|\barmada\b|\bpvp\b|\boutpost\b|\bstation\b|\bdamage\b|\bweapon\b|\bcrit\b|\bcritical\b|\bmitigation\b|\bshield\b|\bhull\b|\bhealth\b|\barmor\b|\bdodge\b|\bpierc|\baccuracy\b|\biso|\bisolytic\b|\bapex\b|\bloot\b|\breward\b|\brepair\b/.test(text);
        }
        function itemTechType(item: any) {
            if (!item || typeof item !== "object") return null;
            const raw =
                item.tech_type
                ?? item.techType
                ?? item.forbidden_tech_type
                ?? item.forbiddenTechType
                ?? item.item?.tech_type
                ?? item.item?.techType
                ?? item.template?.tech_type
                ?? item.template?.techType;
            const value = Number(raw);
            return Number.isFinite(value) ? value : null;
        }
        function resolveStaticTechLabel(item: any, fallbackPrefix: string) {
            const name = pickName(item);
            const id = pickId(item);
            const rank = pickRank(item);
            const targetIsStaticTech = fallbackPrefix === "FT" || fallbackPrefix === "CT";
            if (targetIsStaticTech && id) {
                const gd: any = gameData as any;
                const forbiddenTech = gd?.forbidden_tech?.[Number(id)];
                if (forbiddenTech) {
                    const isChaosTech = Number(forbiddenTech.tech_type) === 1;
                    if (fallbackPrefix === "FT" && isChaosTech) return "";
                    if (fallbackPrefix === "CT" && !isChaosTech) return "";
                    const techName =
                        lookupTranslation(gd?.translations?.forbidden_tech, forbiddenTech?.loca_id, "forbidden_tech_name")
                        ?? name
                        ?? `${fallbackPrefix} ${id}`;
                    return `${cleanResolvedGameLabel(techName)}${rank}`;
                }
            }
            const explicitTechType = itemTechType(item);
            if (fallbackPrefix === "FT" && explicitTechType === 1) return "";
            if (fallbackPrefix === "CT" && explicitTechType !== null && explicitTechType !== 1) return "";
            if (name) return `${cleanResolvedGameLabel(name)}${rank}`;
            if (id && !/rating|power|strength/i.test(String(id))) return `${fallbackPrefix} ${id}${rank}`;
            return "";
        }
        function techLabelsFromJson(raw: unknown, fallbackPrefix: string) {
            const parsed = parseJson(raw);
            const labels = new Set<string>();
            const visit = (value: any) => {
                if (value === null || value === undefined) return;
                if (Array.isArray(value)) {
                    for (const entry of value) visit(entry);
                    return;
                }
                if (typeof value !== "object") {
                    const label = cleanResolvedGameLabel(value);
                    if (label && !/^\d+(\.\d+)?$/.test(label)) labels.add(label);
                    return;
                }
                const directLabel = resolveStaticTechLabel(value, fallbackPrefix);
                if (directLabel) {
                    labels.add(directLabel);
                    return;
                }
                for (const entry of Object.values(value)) visit(entry);
            };
            visit(parsed);
            return [...labels].filter(Boolean).slice(0, 8);
        }
        function activeForbiddenTechLabels(raw: unknown) {
            const parsed = parseJson(raw);
            if (!Array.isArray(parsed)) return [];
            const labels = new Set<string>();
            for (const buff of parsed) {
                if (!buff || typeof buff !== "object") continue;
                const resolved = lookupBattleBuffName(buff.buff_id ?? buff.id, buff.activator_id);
                if (resolved?.type !== "forbidden_tech") continue;
                const rank = pickRank(buff);
                const label = cleanResolvedGameLabel(resolved.activatorDisplayName);
                if (label && !label.startsWith("Unknown ")) labels.add(`${label}${rank}`);
            }
            return [...labels].slice(0, 8);
        }
        function timedBoostLabels(raw: unknown, battleRelevantOnly = true) {
            const parsed = parseJson(raw);
            if (!Array.isArray(parsed)) return [];
            return parsed
                .filter((buff: any) => buff && typeof buff === "object" && (buff.expiry_time || buff.expires_at || buff.duration || buff.duration_seconds))
                .map((buff: any) => {
                    const resolved = lookupBattleBuffName(buff.buff_id ?? buff.id, buff.activator_id);
                    const name = pickName(buff);
                    const id = clean(buff.buff_id ?? buff.id ?? buff.activator_id ?? "");
                    const rank = pickRank(buff);
                    if (resolved) {
                        const category = resolved.type === "consumable" ? "Exo/consumable" : resolved.type.replace(/_/g, " ");
                        return `${cleanResolvedGameLabel(resolved.buffDisplayName)}${rank} (${category})`;
                    }
                    return `${cleanResolvedGameLabel(name) || (id ? `Unresolved boost ${id}` : "Timed boost")}${rank}`;
                })
                .filter(Boolean)
                .filter((label: string) => !battleRelevantOnly || isBattleRelevantTimedBoost(label))
                .slice(0, 8);
        }
        function setupFingerprint(row: any) {
            const forbiddenTechLabels = [
                ...techLabelsFromJson(row.forbidden_tech_json, "FT"),
                ...techLabelsFromJson(row.observed_forbidden_tech_json, "FT"),
                ...activeForbiddenTechLabels(row.active_buffs_json),
            ].filter((value, index, values) => value && values.indexOf(value) === index);
            const chaosTechLabels = [
                ...techLabelsFromJson(row.chaos_tech_json, "CT"),
                ...techLabelsFromJson(row.forbidden_tech_json, "CT"),
                ...techLabelsFromJson(row.observed_chaos_tech_json, "CT"),
            ].filter((value, index, values) => value && values.indexOf(value) === index);
            const projectileLabels = techLabelsFromJson(row.projectile_json, "Projectile");
            const timedBoosts = timedBoostLabels(row.active_buffs_json, true);
            const forbiddenTechRating = Number(row.forbidden_tech_rating);
            const rawForbiddenTech = Number(row.raw_forbidden_tech_attr);
            const hasActualForbiddenTech = forbiddenTechLabels.length > 0;
            const hasActualChaosTech = chaosTechLabels.length > 0;
            const forbiddenTechLabel = forbiddenTechLabels.length
                ? forbiddenTechLabels.join(" + ")
                : Number.isFinite(forbiddenTechRating) && forbiddenTechRating > 0
                    ? `FT rating ${compactRunMetric(forbiddenTechRating)}`
                    : "";
            const chaosTechLabel = chaosTechLabels.join(" + ");
            const projectileLabel = projectileLabels.join(" + ");
            const boostLabel = timedBoosts.join(" + ");
            const parts = [
                forbiddenTechLabel ? `FT: ${forbiddenTechLabel}` : null,
                chaosTechLabel ? `CT: ${chaosTechLabel}` : null,
                projectileLabel ? `Projectile: ${projectileLabel}` : null,
                boostLabel ? `Boosts: ${boostLabel}` : null,
            ].filter(Boolean) as string[];
            const id = stableHash([
                forbiddenTechLabels.join(",").toLowerCase(),
                chaosTechLabels.join(",").toLowerCase(),
                projectileLabels.join(",").toLowerCase(),
                timedBoosts.join(",").toLowerCase(),
                Number.isFinite(forbiddenTechRating) ? forbiddenTechRating : "",
                Number.isFinite(rawForbiddenTech) ? rawForbiddenTech : "",
            ].join("|"));
            return {
                id,
                forbidden_tech_label: forbiddenTechLabel || null,
                chaos_tech_label: chaosTechLabel || null,
                projectile_label: projectileLabel || null,
                active_boosts_label: boostLabel || null,
                tech_label: parts.length ? parts.join(" | ") : "FT/CT/exos not captured",
                has_captured_tech: parts.length > 0,
                has_actual_forbidden_tech: hasActualForbiddenTech,
                has_actual_chaos_tech: hasActualChaosTech,
            };
        }
        function avg(values: number[]) {
            const nums = values.filter((value) => Number.isFinite(value));
            return nums.length ? nums.reduce((sum, value) => sum + value, 0) / nums.length : null;
        }
        function percentile(values: number[], p: number) {
            const nums = values.filter((value) => Number.isFinite(value)).sort((a, b) => a - b);
            if (!nums.length) return null;
            const index = Math.min(nums.length - 1, Math.max(0, Math.ceil((p / 100) * nums.length) - 1));
            return nums[index];
        }
        function pctChange(current: number | null, previous: number | null) {
            if (!Number.isFinite(Number(current)) || !Number.isFinite(Number(previous)) || Number(previous) === 0) return null;
            return ((Number(current) - Number(previous)) / Math.abs(Number(previous))) * 100;
        }
        function confidence(sampleSize: number, qualityWarnings: string[]) {
            if (sampleSize >= 25 && qualityWarnings.length === 0) return "high";
            if (sampleSize >= 8) return "medium";
            return "low";
        }
        function crewFingerprint(row: any) {
            const bridge = [row.captain_name, row.bridge_crew].map(clean).filter(Boolean).join(" / ");
            const belowDeck = clean(row.below_deck_crew);
            const setup = setupFingerprint(row);
            const label = `${clean(row.ship_name)} / ${bridge || "unknown bridge"} / ${belowDeck || "no below deck"}`;
            return {
                id: stableHash([
                    clean(row.ship_name).toLowerCase(),
                    clean(row.captain_name).toLowerCase(),
                    clean(row.bridge_crew).toLowerCase(),
                    clean(row.below_deck_crew).toLowerCase(),
                    setup.id,
                ].join("|")),
                label,
                bridge,
                below_deck: belowDeck,
                setup,
            };
        }
        function comparableKey(row: any) {
            return [
                clean(row.player_id || row.player_name).toLowerCase(),
                clean(row.ship_name).toLowerCase(),
                row.ship_level ?? "",
                row.fleet_grade ?? "",
                clean(row.battle_type || row.encounter_family).toLowerCase(),
                clean(row.target_family || row.opponent_ship_name || row.opponent_name).toLowerCase(),
                row.opponent_ship_level ?? "",
                clean(row.solo_or_group).toLowerCase(),
            ].join("|");
        }
        function runKey(row: any) {
            const fp = crewFingerprint(row);
            return `${comparableKey(row)}|${fp.id}`;
        }
        function summarizeRun(runRows: any[], index: number) {
            const first = runRows[0];
            const last = runRows[runRows.length - 1];
            const fp = crewFingerprint(first);
            const rounds = avg(runRows.map((row) => Number(row.rounds)));
            const netHull = avg(runRows.map((row) => Number(row.net_hull_damage_after_repairs)));
            const damageTaken = avg(runRows.map((row) => Number(row.damage_taken_actual)));
            const damageDealt = avg(runRows.map((row) => Number(row.damage_dealt_actual)));
            const score = avg(runRows.map((row) => Number(row.encounter_score)));
            const trade = avg(runRows.map((row) => Number(row.damage_exchange_ratio)));
            const critTaken = avg(runRows.map((row) => Number(row.crit_rate_taken)));
            const apexMitigation = avg(runRows.map((row) => Number(row.avg_apex_mitigation_pct)));
            const isoMitigation = avg(runRows.map((row) => Number(row.avg_iso_mitigation_pct)));
            const attacksTaken = avg(runRows.map((row) => Number(row.attacks_taken)));
            const knownOutcomes = runRows.filter((row) => row.analytics_ship_wins !== null && row.analytics_ship_wins !== undefined);
            const winCount = knownOutcomes.filter((row) => Number(row.analytics_ship_wins) === 1).length;
            const lossCount = knownOutcomes.filter((row) => Number(row.analytics_ship_wins) === 0).length;
            const deathCount = runRows.filter((row) => Number.isFinite(Number(row.player_final_hhp)) && Number(row.player_final_hhp) <= 0).length;
            const targetKilledCount = runRows.filter((row) => Number.isFinite(Number(row.target_final_hhp)) && Number(row.target_final_hhp) <= 0).length;
            const winRate = knownOutcomes.length ? winCount / knownOutcomes.length : null;
            const survivalRate = runRows.length ? (runRows.length - deathCount) / runRows.length : null;
            const warnings = [
                runRows.length < 5 ? "low_sample_size" : null,
                runRows.some((row) => Number(row.rounds) <= 1) ? "short_battles" : null,
                runRows.some((row) => !clean(row.below_deck_crew)) ? "missing_below_deck" : null,
                lossCount > 0 ? "contains_losses" : null,
                deathCount > 0 ? "ship_destroyed" : null,
            ].filter(Boolean) as string[];
            const successfulRows = runRows.filter((row) => {
                const targetFinal = Number(row.target_final_hhp);
                const playerFinal = Number(row.player_final_hhp);
                const won = row.analytics_ship_wins === null || row.analytics_ship_wins === undefined
                    ? Number.isFinite(targetFinal) && targetFinal <= 0
                    : Number(row.analytics_ship_wins) === 1;
                return won && (!Number.isFinite(playerFinal) || playerFinal > 0);
            });
            const successfulNetHullLosses = successfulRows
                .map((row) => Math.max(0, Number(row.net_hull_damage_after_repairs ?? row.damage_taken_actual ?? 0)))
                .filter((value) => Number.isFinite(value) && value > 0);
            const avgSuccessfulNetHullLoss = avg(successfulNetHullLosses);
            const p75SuccessfulNetHullLoss = percentile(successfulNetHullLosses, 75);
            const worstSuccessfulNetHullLoss = successfulNetHullLosses.length ? Math.max(...successfulNetHullLosses) : null;
            const avgMaxHull = avg(runRows.map((row) => Number(row.player_max_hhp)));
            const avgInitialHull = avg(runRows.map((row) => Number(row.player_initial_hhp)));
            const avgFinalHull = avg(runRows.map((row) => Number(row.player_final_hhp)));
            const projectionHullBudget = Number(avgMaxHull ?? avgInitialHull ?? 0);
            const projectionLoss = Number(avgSuccessfulNetHullLoss ?? 0);
            const conservativeLoss = Math.max(
                projectionLoss,
                Number(p75SuccessfulNetHullLoss ?? 0),
                Number(worstSuccessfulNetHullLoss ?? 0),
            );
            const expectedFromFullHull = projectionHullBudget > 0 && projectionLoss > 0
                ? Math.floor(projectionHullBudget / projectionLoss)
                : null;
            const conservativeFromFullHull = projectionHullBudget > 0 && conservativeLoss > 0
                ? Math.floor(projectionHullBudget / conservativeLoss)
                : null;
            const projectionWarnings = [
                runRows.length < 10 ? "low_sample_size" : null,
                successfulRows.length < runRows.length ? "contains_failed_or_dead_battles" : null,
                expectedFromFullHull !== null && expectedFromFullHull > successfulRows.length * 20 ? "large_extrapolation" : null,
                projectionLoss > 0 && projectionHullBudget > 0 && projectionLoss / projectionHullBudget < 0.001 ? "tiny_hull_loss_per_kill" : null,
                "not_a_validated_continuous_farm_run",
            ].filter(Boolean) as string[];
            const projectionReliability =
                lossCount > 0 || deathCount > 0 || targetKilledCount < runRows.length
                    ? "unsafe"
                    : runRows.length >= 25 && projectionWarnings.length <= 1
                        ? "medium"
                        : runRows.length >= 10
                            ? "low"
                            : "very low";
            const estimatedKillsRemaining = expectedFromFullHull !== null && conservativeFromFullHull !== null
                ? {
                    expected: expectedFromFullHull,
                    conservative: conservativeFromFullHull,
                    observed_kills: targetKilledCount,
                    observed_battles: runRows.length,
                    avg_net_hull_per_successful_kill: avgSuccessfulNetHullLoss,
                    worst_net_hull_per_successful_kill: worstSuccessfulNetHullLoss,
                    avg_max_hull: avgMaxHull,
                    avg_initial_hull: avgInitialHull,
                    avg_final_hull: avgFinalHull,
                    reliability: projectionReliability,
                    warnings: projectionWarnings,
                    basis: "Projects from observed successful-kill net hull loss and this ship's observed max/initial hull. It is not a validated continuous-farming count.",
                }
                : null;

            return {
                run_id: stableHash(`${runKey(first)}|${first.battle_time}|${last.battle_time}|${index}`),
                crew_fingerprint_id: fp.id,
                crew_label: fp.label,
                bridge_officers: fp.bridge,
                below_deck_officers: fp.below_deck,
                forbidden_tech_label: fp.setup.forbidden_tech_label,
                chaos_tech_label: fp.setup.chaos_tech_label,
                projectile_label: fp.setup.projectile_label,
                active_boosts_label: fp.setup.active_boosts_label,
                setup_tech_label: fp.setup.tech_label,
                has_captured_tech: fp.setup.has_captured_tech,
                has_actual_forbidden_tech: fp.setup.has_actual_forbidden_tech,
                has_actual_chaos_tech: fp.setup.has_actual_chaos_tech,
                avg_forbidden_tech_rating: avg(runRows.map((row) => Number(row.forbidden_tech_rating))),
                tech_snapshot_confidence: first.tech_snapshot_confidence,
                tech_snapshot_age_days: first.tech_snapshot_age_days,
                player_id: first.player_id,
                player_name: first.player_name,
                ship_name: first.ship_name,
                ship_level: first.ship_level,
                fleet_grade: first.fleet_grade,
                battle_type: first.battle_type,
                encounter_family: first.encounter_family,
                target_family: first.target_family,
                target_level: first.opponent_ship_level,
                solo_or_group: first.solo_or_group,
                first_seen: first.battle_time,
                last_seen: last.battle_time,
                battles: runRows.length,
                avg_rounds: rounds,
                avg_damage_dealt: damageDealt,
                avg_damage_taken: damageTaken,
                avg_net_hull_damage_after_repairs: netHull,
                avg_player_initial_hhp: avgInitialHull,
                avg_player_final_hhp: avg(runRows.map((row) => Number(row.player_final_hhp))),
                avg_player_max_hhp: avgMaxHull,
                win_count: winCount,
                loss_count: lossCount,
                death_count: deathCount,
                target_killed_count: targetKilledCount,
                win_rate: winRate,
                survival_rate: survivalRate,
                avg_damage_exchange_ratio: trade,
                avg_mitigation_pct: avg(runRows.map((row) => Number(row.avg_overall_mitigation_pct))),
                avg_iso_mitigation_pct: isoMitigation,
                avg_apex_mitigation_pct: apexMitigation,
                avg_crit_rate: avg(runRows.map((row) => Number(row.crit_rate_dealt))),
                avg_crit_rate_taken: critTaken,
                avg_attacks_taken: attacksTaken,
                avg_hull_repair_per_round: avg(runRows.map((row) => Number(row.hull_repair_per_round))),
                avg_encounter_score: score,
                score_basis: first.score_basis,
                confidence: confidence(runRows.length, warnings),
                quality_warnings: warnings,
                estimated_kills_remaining: estimatedKillsRemaining,
                comparison_key: comparableKey(first),
                run_key: runKey(first),
                event_ids: runRows.map((row) => row.event_id),
            };
        }

        const ascending = [...rows].reverse();
        const activeRuns = new Map<string, any[]>();
        const completedRuns: any[][] = [];

        for (const row of ascending) {
            const key = runKey(row);
            const run = activeRuns.get(key);
            const rowTime = new Date(row.battle_time ?? 0).getTime();
            const lastTime = run?.length ? new Date(run[run.length - 1].battle_time ?? 0).getTime() : null;
            const gapMinutes = lastTime && Number.isFinite(rowTime) && Number.isFinite(lastTime)
                ? (rowTime - lastTime) / 60000
                : 0;
            if (!run || gapMinutes > windowMinutes) {
                if (run?.length) completedRuns.push(run);
                activeRuns.set(key, [row]);
            } else {
                run.push(row);
            }
        }
        for (const run of activeRuns.values()) {
            if (run.length) completedRuns.push(run);
        }

        const summarized: any[] = completedRuns.map((run, index) => summarizeRun(run, index));
        summarized.sort((a, b) => String(b.last_seen).localeCompare(String(a.last_seen)));

        const previousByComparable = new Map<string, any[]>();
        for (const run of [...summarized].sort((a, b) => String(a.last_seen).localeCompare(String(b.last_seen)))) {
            const history = previousByComparable.get(run.comparison_key) ?? [];
            const previous = history[history.length - 1] ?? null;
            run.previous_run = previous
                ? {
                    run_id: previous.run_id,
                    crew_fingerprint_id: previous.crew_fingerprint_id,
                    crew_label: previous.crew_label,
                    battles: previous.battles,
                    last_seen: previous.last_seen,
                    avg_rounds_delta_pct: pctChange(run.avg_rounds, previous.avg_rounds),
                    avg_net_hull_damage_delta_pct: pctChange(run.avg_net_hull_damage_after_repairs, previous.avg_net_hull_damage_after_repairs),
                    avg_score_delta_pct: pctChange(run.avg_encounter_score, previous.avg_encounter_score),
                    avg_damage_exchange_delta_pct: pctChange(run.avg_damage_exchange_ratio, previous.avg_damage_exchange_ratio),
                    avg_crit_rate_taken_delta_pct: pctChange(run.avg_crit_rate_taken, previous.avg_crit_rate_taken),
                    avg_apex_mitigation_delta_pct: pctChange(run.avg_apex_mitigation_pct, previous.avg_apex_mitigation_pct),
                    win_rate_delta_pct: pctChange(run.win_rate, previous.win_rate),
                    survival_rate_delta_pct: pctChange(run.survival_rate, previous.survival_rate),
                    loss_count: previous.loss_count,
                    death_count: previous.death_count,
                    forbidden_tech_label: previous.forbidden_tech_label,
                    chaos_tech_label: previous.chaos_tech_label,
                    projectile_label: previous.projectile_label,
                    active_boosts_label: previous.active_boosts_label,
                    setup_tech_label: previous.setup_tech_label,
                    avg_forbidden_tech_rating: previous.avg_forbidden_tech_rating,
                    changed: {
                        bridge: run.bridge_officers !== previous.bridge_officers,
                        below_deck: run.below_deck_officers !== previous.below_deck_officers,
                        forbidden_tech: (
                                run.has_actual_forbidden_tech
                                && previous.has_actual_forbidden_tech
                                && run.forbidden_tech_label !== previous.forbidden_tech_label
                            ) || (
                                !run.has_actual_forbidden_tech
                                && !previous.has_actual_forbidden_tech
                                && Number.isFinite(Number(run.avg_forbidden_tech_rating))
                                && Number.isFinite(Number(previous.avg_forbidden_tech_rating))
                                && Number(run.avg_forbidden_tech_rating) !== Number(previous.avg_forbidden_tech_rating)
                            ),
                        chaos_tech: run.has_actual_chaos_tech
                            && previous.has_actual_chaos_tech
                            && run.chaos_tech_label !== previous.chaos_tech_label,
                        projectile: run.projectile_label !== previous.projectile_label,
                        active_boosts: run.active_boosts_label !== previous.active_boosts_label,
                        crew: run.crew_fingerprint_id !== previous.crew_fingerprint_id,
                    },
                }
                : null;
            run.what_changed = run.previous_run
                ? [
                    run.previous_run.changed.bridge ? "Bridge crew changed" : null,
                    run.previous_run.changed.below_deck ? "Below deck changed" : null,
                    run.previous_run.changed.forbidden_tech ? "Forbidden tech changed" : null,
                    run.previous_run.changed.chaos_tech ? "Chaos tech changed" : null,
                    run.previous_run.changed.projectile ? "Projectile changed" : null,
                    run.previous_run.changed.active_boosts ? "Timed boost/exo changed" : null,
                    !run.previous_run.changed.crew ? "Same full setup repeated" : null,
                ].filter(Boolean)
                : ["First observed run for this ship/target/player cohort"];
            history.push(run);
            previousByComparable.set(run.comparison_key, history);
        }

        const runs = summarized.slice(0, limit);
        res.json({
            count: runs.length,
            scanned_battles: rows.length,
            window_days: days,
            run_window_minutes: windowMinutes,
            runs,
        });
    }));

    app.get("/ship-comparison/abilities", requireApiClient, (_req, res) => {
        const abilities = db.prepare(`SELECT officer_id, officer_name, ability_role, ability_id, ability_name, ability_text
            FROM stfc_officer_ability_catalog WHERE length(trim(ability_text)) > 0
            ORDER BY officer_id, ability_role`).all();
        res.json({abilities});
    });

    app.get("/ship-comparison/recent-builds", requireApiClient, analyticsRoute(async (req, res) => {
        const limit = Math.max(1, Math.min(Number(req.query.limit ?? 50), 200));
        const encounter = typeof req.query.encounter === "string" ? req.query.encounter.trim() : "";
        const target = typeof req.query.target === "string" ? req.query.target.trim() : "";
        const ship = typeof req.query.ship === "string" ? req.query.ship.trim() : "";
        const search = typeof req.query.search === "string" ? req.query.search.trim() : "";
        const useRecentWindow = !encounter || encounter === "all";
        const recentLookback = Math.max(limit * 20, Number(process.env.STFC_RECENT_BUILD_EVENT_LOOKBACK ?? 7500));
        const apiClient = res.locals.apiClient as ApiClient | undefined;
        const scope = eventAllianceScope("e", apiClient);

        const eventId=Number(req.query.crewEvent);
        if(Number.isSafeInteger(eventId)&&eventId>0){
            // Check visibility on each matching target before LIMIT. Building an
            // account-wide event ID list twice per page overwhelms short requests.
            const cursor=Number(req.query.beforeEvent);
            const paging=Number.isSafeInteger(cursor)&&cursor>0;
            const combat=req.query.combat === "1";
            const pageLimit=combat ? Math.min(limit,17) : limit;
            const args=[eventId,...scope.params,...scope.params,...(paging?[cursor]:[]),pageLimit];
            const parsed = await readAnalytics(parsedCrewSql(scope.sql,paging,false,combat,true), args);
            const next=parsed[0]?.crew_page_size===pageLimit-1?parsed[0]?.crew_cursor:null;
            return res.json({count:parsed.length,builds:parsed,source:"parsed",next});
        }

        const where: string[] = [
            "s.ship_name IS NOT NULL",
            "(s.captain_name IS NOT NULL OR s.bridge_crew IS NOT NULL)",
        ];
        const params: any[] = [];

        if (scope.sql) {
            where.push(`EXISTS (SELECT 1 FROM stfc_events e WHERE e.id = s.event_id ${scope.sql})`);
            params.push(...scope.params);
        }

        if (useRecentWindow) {
            where.push("s.event_id >= (SELECT COALESCE(MAX(id) - ?, 0) FROM stfc_events)");
            params.push(recentLookback);
        }

        if (encounter === "solo-armada") {
            where.push("s.battle_type = ? AND s.solo_or_group = ?");
            params.push("armada", "solo");
        } else if (encounter && encounter !== "all") {
            where.push("(s.battle_type = ? OR s.encounter_family = ?)");
            params.push(encounter, encounter);
        }
        if (target) {
            where.push(`(
                COALESCE(s.target_family, '') LIKE ?
                OR COALESCE(s.opponent_name, '') LIKE ?
                OR COALESCE(s.opponent_ship_name, '') LIKE ?
            )`);
            const like = `%${target}%`;
            params.push(like, like, like);
        }
        if (ship) {
            where.push("COALESCE(s.ship_name, '') LIKE ?");
            params.push(`%${ship}%`);
        }
        if (search) {
            where.push(`(
                COALESCE(s.player_name, '') LIKE ?
                OR COALESCE(s.display_name, '') LIKE ?
                OR COALESCE(s.ship_name, '') LIKE ?
                OR COALESCE(s.target_family, '') LIKE ?
                OR COALESCE(s.captain_name, '') LIKE ?
                OR COALESCE(s.bridge_crew, '') LIKE ?
                OR COALESCE(s.below_deck_crew, '') LIKE ?
                OR COALESCE(s.opponent_name, '') LIKE ?
                OR COALESCE(s.opponent_ship_name, '') LIKE ?
            )`);
            const like = `%${search}%`;
            params.push(like, like, like, like, like, like, like, like, like);
        }

        const rows = await readAnalytics(`
            SELECT
                s.event_id,
                s.battle_id,
                s.battle_time,
                s.ship_id,
                s.side,
                s.display_name,
                s.player_id,
                s.player_name,
                s.ship_name,
                s.ship_level,
                s.hull_id,
                s.fleet_grade,
                s.offense_rating,
                s.defense_rating,
                s.health_rating,
                s.officer_rating,
                s.deflector_rating,
                s.forbidden_tech_rating,
                s.battle_type,
                s.encounter_family,
                s.target_family,
                s.solo_or_group,
                s.opponent_name,
                s.opponent_ship_name,
                s.opponent_ship_level,
                s.captain_name,
                s.bridge_crew,
                s.below_deck_crew,
                s.rounds,
                s.attacks_dealt,
                s.attacks_taken,
                s.damage_dealt_per_round,
                s.damage_taken_per_round,
                s.damage_exchange_ratio,
                s.avg_overall_mitigation_pct,
                s.crit_rate_dealt,
                s.hull_repair_per_round,
                NULL AS ops_level,
                NULL AS snapshot_ship_tier,
                NULL AS snapshot_ship_strength,
                NULL AS profile_snapshot_age_days,
                NULL AS profile_confidence
            FROM stfc_recent_ship_builds s
            WHERE ${where.join(" AND ")}
            ORDER BY s.event_id DESC
            LIMIT ?
        `, [...params, limit]);

        res.json({ count: rows.length, builds: rows });
    }));

    const handleStfcAiAssist = async (req: any, res: any) => {
        const client = res.locals.apiClient as ApiClient | undefined;
        const question = String(req.body?.question ?? "").trim().slice(0, 500);
        const context = req.body?.context ?? {};
        const payload = {
            source: "stfc-toolbox",
            feature: String(req.body?.feature ?? "ship-comparison").slice(0, 80),
            question,
            context,
            limits: {
                max_answer_chars: Number.isFinite(AI_MAX_ANSWER_CHARS)
                    ? Math.max(1200, Math.min(AI_MAX_ANSWER_CHARS, 6000))
                    : 3200,
                style: "grounded_local_sync",
            },
        };
        const payloadText = JSON.stringify(payload);
        const payloadBytes = Buffer.byteLength(payloadText, "utf8");
        const maxPayloadBytes = Number.isFinite(AI_REQUEST_LIMIT_BYTES)
            ? Math.max(12_000, Math.min(AI_REQUEST_LIMIT_BYTES, 160_000))
            : 64_000;

        if (!question) {
            res.status(400).json({ error: "Question is required" });
            return;
        }
        if (payloadBytes > maxPayloadBytes) {
            res.json(buildContextLimitAnswer(payload, payloadBytes, maxPayloadBytes));
            return;
        }

        const since = new Date(Date.now() - 60 * 60 * 1000).toISOString();
        const recentCount = db.prepare(`
            SELECT COUNT(*) AS count
            FROM ai_request_log
            WHERE feature = ? AND COALESCE(api_client_id, -1) = COALESCE(?, -1) AND created_at >= ?
        `).get(payload.feature, client?.id ?? null, since) as { count: number };

        if (recentCount.count >= SWATBOT_HOURLY_LIMIT) {
            res.status(429).json({ error: `AI limit reached. Try again later. Limit is ${SWATBOT_HOURLY_LIMIT} requests per hour.` });
            return;
        }

        let evidence: any[] | undefined;
        if (payload.feature === "crew-evidence-v2") {
            res.setHeader("Cache-Control", "private, no-store");
            let query;
            try { query = crewEvidence(context.filters ?? {}, client?.id); }
            catch (err) { return res.status(400).json({error:err instanceof Error ? err.message : "Invalid filters"}); }
            try { evidence = await readAnalytics(query.sql,query.params); }
            catch { return res.status(503).json({error:"Battle history is busy. Try again in a moment."}); }
            if (!evidence.length) return res.json({evidence,source:"database",answer:"No scored battles match these filters. Try a different target, level or upload source."});
            payload.context = {goal:query.objective};

        }
        const requestHash = createHash("sha256").update(payloadText).digest("hex");
        const logRequest = (status: string, responseChars = 0) => {
            try {
                db.prepare(`
                    INSERT INTO ai_request_log (api_client_id, feature, request_hash, prompt_chars, response_chars, status)
                    VALUES (?, ?, ?, ?, ?, ?)
                `).run(client?.id ?? null, payload.feature, requestHash, payloadText.length, responseChars, status);
            } catch (err) {
                console.warn("Could not log AI request:", err);
            }
        };

        try {
            const localAnswer = await callLocalStfcAi(payload);
            logRequest("ok_local", localAnswer.answer.length);
            res.json(evidence ? {...explainComparison(evidence,payload.context.goal,question,localAnswer.answer),evidence} : localAnswer);
            return;
        } catch (localError) {
            if (evidence) {
                logRequest("crew_evidence_only");
                return res.json({...explainComparison(evidence,payload.context.goal,question),evidence,degraded:true});
            }
            const localReason = localError instanceof Error ? localError.message : "Could not reach local STFC AI Assist";
            if (/max_prompt_len|2048 tokens|input_ids\.get_size|prompt.*too (large|long)/i.test(localReason)) {
                const promptLimitAnswer = buildContextLimitAnswer(
                    payload,
                    Buffer.byteLength(JSON.stringify(buildLocalAiContext(payload)), "utf8"),
                    Number.isFinite(LOCAL_AI_CONTEXT_CHARS) ? Math.max(900, Math.min(LOCAL_AI_CONTEXT_CHARS, 2400)) : 1800,
                );
                logRequest("local_prompt_limit", promptLimitAnswer.answer.length);
                res.json({
                    ...promptLimitAnswer,
                    source: "local-ai-context-limit",
                    answer: `${promptLimitAnswer.answer}\n\nLocal AI note: the NPU model rejected the prompt length. This was not sent to SwatBot or OpenAI.`,
                });
                return;
            }

            if (!envFlag("STFC_AI_ALLOW_SWATBOT_FALLBACK", false)) {
                logRequest("local_unavailable");
                res.status(/aborted|abort|timeout/i.test(localReason) ? 504 : 503).json({
                    source: "local-ai-unavailable",
                    degraded: true,
                    answer: [
                        "I could not reach the local STFC AI service, so I did not send this request to SwatBot or OpenAI.",
                        `Loaded context: ${summarizeAiContext(payload)}.`,
                        `Local AI status: ${localReason}.`,
                        "Start or restart the local AI service, then ask again. The website AskAI path is now local-sync first so it can use the same battle logic as the parser.",
                    ].join("\n"),
                });
                return;
            }
        }

        const swatbotUrl = process.env.STFC_SWATBOT_URL?.trim();
        if (!swatbotUrl) {
            logRequest("missing_swatbot_fallback");
            res.json({
                source: "local-ai-unavailable",
                degraded: true,
                answer: "Local STFC AI was unavailable, and SwatBot fallback is not configured. Start the local AI service and ask again.",
            });
            return;
        }

        try {
            const headers: Record<string, string> = { "content-type": "application/json" };
            const swatbotToken = process.env.STFC_SWATBOT_TOKEN?.trim();
            if (swatbotToken) headers.authorization = `Bearer ${swatbotToken}`;

            const configuredTimeout = Number(process.env.STFC_SWATBOT_TIMEOUT_MS ?? 55_000);
            const timeoutMs = Number.isFinite(configuredTimeout)
                ? Math.max(5_000, Math.min(configuredTimeout, 110_000))
                : 55_000;
            const controller = new AbortController();
            const timeout = setTimeout(() => controller.abort(), timeoutMs);
            const upstream = await fetch(swatbotUrl, {
                method: "POST",
                headers,
                body: payloadText,
                signal: controller.signal,
            });
            let text = "";
            try {
                text = await upstream.text();
                logRequest(upstream.ok ? "ok" : `upstream_${upstream.status}`, text.length);
            } finally {
                clearTimeout(timeout);
            }

            if (!upstream.ok) {
                res.status(502).json({ error: `STFC AI Assist returned ${upstream.status}`, detail: text.slice(0, 1000) });
                return;
            }

            try {
                const parsed = JSON.parse(text);
                res.json(parsed);
            } catch {
                res.json({ answer: text });
            }
        } catch (error) {
            logRequest("error");
            if (error instanceof Error && error.name === "AbortError") {
                res.status(504).json({ error: "STFC AI Assist timed out. Try a smaller question or restart the AI bridge.", timeout_ms: Number(process.env.STFC_SWATBOT_TIMEOUT_MS ?? 55_000) });
                return;
            }
            res.status(502).json({ error: error instanceof Error ? error.message : "Could not reach STFC AI Assist" });
        }
    };

    app.post("/ai/stfc-ai-assist", optionalApiClient, handleStfcAiAssist);
    app.post("/ai/swatbot", requireApiClient, handleStfcAiAssist);
    app.post("/news/ingest", requireApiClient, async (req, res) => {
        const source = String(req.body?.source ?? req.body?.type ?? "game_news_sync").trim() || "game_news_sync";
        const items = normalizeNewsPayload(req.body, source);
        if (!items.length) {
            res.status(400).json({ error: "No news items found in payload" });
            return;
        }

        const result = saveNewsItems(items);
        const discord = await publishNewsIfEnabled();
        res.json({ ok: true, ...result, discord });
    });

    app.post("/quick-scans/ingest", requireApiClient, (req, res) => {
        const gate = quickScanAccess(res.locals.apiClient as ApiClient | undefined);
        if (!gate.ok) {
            res.status(gate.status).json({ error: gate.error, quick_scan: gate.settings });
            return;
        }

        const source = String(req.body?.source ?? req.body?.type ?? "quick_scan").trim() || "quick_scan";
        const scans = normalizeQuickScanPayload(req.body, source);
        if (!scans.length) {
            res.status(400).json({ error: "No quick scan items found in payload" });
            return;
        }

        const result = saveQuickScans(scans);
        console.log(`[quick-scan] saved=${result.saved} received=${result.received} source=${source}`);
        res.json({ ok: true, type: "quick_scan", ...result });
    });

    app.post("/feedback", (req, res) => {
        if (!allowFeedbackAttempt(req)) {
            res.status(429).json({ error: "Too many feedback submissions. Please try again later." });
            return;
        }

        const message = cleanFeedbackText(req.body?.message, 4000);
        if (message.length < 8) {
            res.status(400).json({ error: "Feedback message is required." });
            return;
        }

        const token = requestToken(req);
        const client = token ? apiClientForToken(token) : undefined;
        const category = cleanFeedbackChoice(
            req.body?.category,
            ["general", "bug", "parser", "ai_answer", "feature", "account", "territory", "battle_log", "other"],
            "general",
        );
        const severity = cleanFeedbackChoice(req.body?.severity, ["low", "normal", "high", "urgent"], "normal");
        const subject = cleanFeedbackText(req.body?.subject, 160) || null;
        const pagePath = cleanFeedbackText(req.body?.page_path ?? req.body?.pagePath, 220) || null;
        const pageTitle = cleanFeedbackText(req.body?.page_title ?? req.body?.pageTitle, 160) || null;
        const url = cleanFeedbackText(req.body?.url, 500) || null;
        const playerName = cleanFeedbackText(req.body?.player_name ?? req.body?.playerName ?? client?.display_name, 120) || null;
        const allianceId = cleanFeedbackText(req.body?.alliance_id ?? req.body?.allianceId ?? client?.alliance_id, 120) || null;
        const contextJson = compactFeedbackContext(req.body?.context);

        const result = db.prepare(`
            INSERT INTO stfc_feedback (
                api_client_id, player_name, alliance_id, page_path, page_title, url,
                category, severity, subject, message, context_json, status
            )
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'new')
        `).run(client?.id ?? null, playerName, allianceId, pagePath, pageTitle, url, category, severity, subject, message, contextJson);

        res.status(201).json({ ok: true, feedback_id: Number(result.lastInsertRowid) });
    });

    app.get("/admin/feedback", requireAdmin, (req, res) => {
        const allowedStatuses = ["new", "reviewing", "planned", "fixed", "closed", "spam"];
        const status = cleanFeedbackChoice(req.query.status, allowedStatuses, "");
        const category = cleanFeedbackChoice(
            req.query.category,
            ["general", "bug", "parser", "ai_answer", "feature", "account", "territory", "battle_log", "other"],
            "",
        );
        const limit = Math.max(1, Math.min(Number(req.query.limit ?? 100), 250));
        const params: any[] = [];
        const where: string[] = [];
        if (status) {
            where.push("f.status = ?");
            params.push(status);
        }
        if (category) {
            where.push("f.category = ?");
            params.push(category);
        }

        const whereSql = where.length ? `WHERE ${where.join(" AND ")}` : "";
        const feedback = db.prepare(`
            SELECT
                f.feedback_id, f.api_client_id, f.player_name, f.alliance_id, f.page_path,
                f.page_title, f.url, f.category, f.severity, f.subject, f.message,
                f.context_json, f.status, f.admin_notes, f.created_at, f.updated_at, f.resolved_at,
                c.display_name AS token_display_name
            FROM stfc_feedback f
            LEFT JOIN api_clients c ON c.id = f.api_client_id
            ${whereSql}
            ORDER BY f.created_at DESC, f.feedback_id DESC
            LIMIT ?
        `).all(...params, limit);

        const counts = db.prepare(`
            SELECT status, COUNT(*) AS count
            FROM stfc_feedback
            GROUP BY status
            ORDER BY status
        `).all();

        res.json({ feedback, counts });
    });

    app.patch("/admin/feedback/:id", requireAdmin, (req, res) => {
        const id = Number(req.params.id);
        if (!Number.isFinite(id)) {
            res.status(400).json({ error: "Invalid feedback id" });
            return;
        }

        const existing = db.prepare(`
            SELECT status, admin_notes
            FROM stfc_feedback
            WHERE feedback_id = ?
        `).get(id) as { status: string; admin_notes: string | null } | undefined;
        if (!existing) {
            res.status(404).json({ error: "Feedback not found" });
            return;
        }

        const status = cleanFeedbackChoice(
            req.body?.status ?? existing.status,
            ["new", "reviewing", "planned", "fixed", "closed", "spam"],
            existing.status,
        );
        const adminNotes = req.body?.admin_notes === undefined ? existing.admin_notes : cleanFeedbackText(req.body.admin_notes, 4000);
        const resolvedAt = status === "fixed" || status === "closed" ? new Date().toISOString() : null;

        db.prepare(`
            UPDATE stfc_feedback
            SET status = ?, admin_notes = ?, updated_at = ?, resolved_at = COALESCE(?, resolved_at)
            WHERE feedback_id = ?
        `).run(status, adminNotes || null, new Date().toISOString(), resolvedAt, id);

        res.json({ ok: true, feedback_id: id, status, admin_notes: adminNotes || null });
    });

    app.post("/admin/news/sync-official", requireAdmin, async (_req, res) => {
        try {
            const result = await syncOfficialNews();
            res.json({ ok: true, ...result });
        } catch (err) {
            console.error("Official news sync failed:", err);
            res.status(500).json({ error: err instanceof Error ? err.message : "Official news sync failed" });
        }
    });

    app.post("/admin/news/publish-discord", requireAdmin, async (req, res) => {
        try {
            const limit = Math.max(1, Math.min(Number(req.body?.limit ?? 5), 20));
            const result = await publishNewsToDiscord(limit);
            res.json(result);
        } catch (err) {
            console.error("Discord news publish failed:", err);
            res.status(500).json({ error: err instanceof Error ? err.message : "Discord news publish failed" });
        }
    });

    app.get("/admin/api-clients", requireAdmin, (_req, res) => {
        const clients = db.prepare(`
            SELECT id, display_name, player_id, alliance_id, can_read_mcp, can_write_mcp, battlelogs_shared, is_active, created_at, last_seen_at
            FROM api_clients
            ORDER BY created_at DESC, id DESC
        `).all();
        res.json({ clients });
    });

    app.post("/admin/api-clients", requireAdmin, (req, res) => {
        const displayName = String(req.body?.display_name ?? "").trim();
        const allianceId = String(req.body?.alliance_id ?? "default").trim() || "default";
        const playerId = req.body?.player_id ? String(req.body.player_id).trim() : null;
        const canReadMcp = req.body?.can_read_mcp === undefined ? 1 : (req.body.can_read_mcp ? 1 : 0);
        const canWriteMcp = req.body?.can_write_mcp ? 1 : 0;
        const battlelogsShared = req.body?.battlelogs_shared === undefined ? 1 : (req.body.battlelogs_shared ? 1 : 0);

        if (!displayName) {
            res.status(400).json({ error: "display_name is required" });
            return;
        }

        const token = randomBytes(32).toString("hex");
        const result = db.prepare(`
            INSERT INTO api_clients (api_key, display_name, player_id, alliance_id, can_read_mcp, can_write_mcp, battlelogs_shared, is_active)
            VALUES (?, ?, ?, ?, ?, ?, ?, 1)
        `).run(token, displayName, playerId, allianceId, canReadMcp, canWriteMcp, battlelogsShared);

        res.status(201).json({
            id: Number(result.lastInsertRowid),
            api_key: token,
            display_name: displayName,
            player_id: playerId,
            alliance_id: allianceId,
            can_read_mcp: canReadMcp,
            can_write_mcp: canWriteMcp,
            battlelogs_shared: battlelogsShared,
            is_active: 1,
        });
    });

    app.patch("/admin/api-clients/:id", requireAdmin, (req, res) => {
        const id = Number(req.params.id);
        if (!Number.isFinite(id)) {
            res.status(400).json({ error: "Invalid api client id" });
            return;
        }

        const existing = db.prepare(`
            SELECT is_active, can_read_mcp, can_write_mcp, battlelogs_shared
            FROM api_clients
            WHERE id = ?
        `).get(id) as { is_active: number; can_read_mcp: number; can_write_mcp: number; battlelogs_shared: number } | undefined;
        if (!existing) {
            res.status(404).json({ error: "API client not found" });
            return;
        }

        const isActive = req.body?.is_active === undefined ? existing.is_active : (req.body.is_active ? 1 : 0);
        const canReadMcp = req.body?.can_read_mcp === undefined ? existing.can_read_mcp : (req.body.can_read_mcp ? 1 : 0);
        const canWriteMcp = req.body?.can_write_mcp === undefined ? existing.can_write_mcp : (req.body.can_write_mcp ? 1 : 0);
        const battlelogsShared = req.body?.battlelogs_shared === undefined ? existing.battlelogs_shared : (req.body.battlelogs_shared ? 1 : 0);
        const result = db.prepare(`
            UPDATE api_clients
            SET is_active = ?, can_read_mcp = ?, can_write_mcp = ?, battlelogs_shared = ?
            WHERE id = ?
        `).run(isActive, canReadMcp, canWriteMcp, battlelogsShared, id);
        if (!result.changes) {
            res.status(404).json({ error: "API client not found" });
            return;
        }

        res.json({ ok: true, id, is_active: isActive, can_read_mcp: canReadMcp, can_write_mcp: canWriteMcp, battlelogs_shared: battlelogsShared });
    });

    interface StfcEventRow {
        id: number;
        raw_json: string;
        battle_time: string;
    }

    app.get("/battles/:id/insights", requireApiClient, analyticsRoute(async (req, res) => {
        const id = Number(req.params.id);
        if (!Number.isFinite(id)) {
            return res.status(400).json({ error: "Invalid battle id" });
        }

        const apiClient = res.locals.apiClient as ApiClient | undefined;
        const scope = eventAllianceScope("e", apiClient);

        function numberOrNull(value: unknown) {
            const number = Number(value);
            return Number.isFinite(number) ? number : null;
        }

        function text(value: unknown) {
            return String(value ?? "").trim();
        }

        function avg(rows: any[], field: string) {
            const values = rows
                .map((row) => Number(row?.[field]))
                .filter((value) => Number.isFinite(value));
            return values.length ? values.reduce((sum, value) => sum + value, 0) / values.length : null;
        }

        function pctChange(current: unknown, baseline: unknown) {
            const currentNumber = Number(current);
            const baselineNumber = Number(baseline);
            if (!Number.isFinite(currentNumber) || !Number.isFinite(baselineNumber) || baselineNumber === 0) return null;
            return ((currentNumber - baselineNumber) / Math.abs(baselineNumber)) * 100;
        }

        function rank(rows: any[], field: string, direction: "high" | "low") {
            const values = rows
                .map((row) => ({ event_id: row.event_id, value: Number(row?.[field]) }))
                .filter((row) => Number.isFinite(row.value));
            values.sort((a, b) => direction === "high" ? b.value - a.value : a.value - b.value);
            const index = values.findIndex((row) => Number(row.event_id) === id);
            return {
                rank: index >= 0 ? index + 1 : null,
                sample_size: values.length,
                best_event_id: values[0]?.event_id ?? null,
                best_value: values[0]?.value ?? null,
                worst_event_id: values[values.length - 1]?.event_id ?? null,
                worst_value: values[values.length - 1]?.value ?? null,
            };
        }

        function confidence(sampleSize: number, exactCrewSample: number) {
            if (sampleSize >= 25 && exactCrewSample >= 5) return "high";
            if (sampleSize >= 8) return "medium";
            return "low";
        }

        function crewLabel(row: any) {
            const bridge = [row.captain_name, row.bridge_crew].map(text).filter(Boolean).join(" / ");
            const below = text(row.below_deck_crew);
            return `${bridge || "Unknown bridge"}${below ? ` | BD: ${below}` : ""}`;
        }

        function sameCrew(row: any, focal: any) {
            return text(row.captain_name).toLowerCase() === text(focal.captain_name).toLowerCase()
                && text(row.bridge_crew).toLowerCase() === text(focal.bridge_crew).toLowerCase()
                && text(row.below_deck_crew).toLowerCase() === text(focal.below_deck_crew).toLowerCase();
        }

        function normalizedName(value: unknown) {
            return text(value)
                .toLowerCase()
                .replace(/\[[^\]]+\]/g, "")
                .replace(/[^a-z0-9]+/g, "");
        }

        function rowMatchesPlayer(row: any, playerId?: string | null, displayName?: string | null) {
            const rowPlayerId = text(row.player_id);
            if (playerId && rowPlayerId && rowPlayerId === text(playerId)) return true;

            const wanted = normalizedName(displayName);
            if (!wanted) return false;

            const names = [
                row.player_name,
                row.display_name,
            ].map(normalizedName).filter(Boolean);

            return names.some((name) => name === wanted || name.includes(wanted) || wanted.includes(name));
        }

        function chooseFocalSide(rows: any[], owner: any) {
            if (!rows.length) return null;

            const scored = rows.map((row) => {
                let score = 0;
                if (rowMatchesPlayer(row, apiClient?.player_id, apiClient?.display_name)) score += 100;
                if (owner?.uploader_player_id && text(row.player_id) === text(owner.uploader_player_id)) score += 80;
                if (row.side === "initiator") score += 5;
                return { row, score };
            });

            scored.sort((a, b) => b.score - a.score || Number(b.row.encounter_score ?? 0) - Number(a.row.encounter_score ?? 0));
            return scored[0]?.row ?? rows[0];
        }

        function summarizeCohort(rows: any[]) {
            return {
                sample_size: rows.length,
                avg_rounds: avg(rows, "rounds"),
                avg_damage_dealt: avg(rows, "damage_dealt_actual"),
                avg_damage_taken: avg(rows, "damage_taken_actual"),
                avg_damage_dealt_per_round: avg(rows, "damage_dealt_per_round"),
                avg_damage_taken_per_round: avg(rows, "damage_taken_per_round"),
                avg_net_hull_damage_after_repairs: avg(rows, "net_hull_damage_after_repairs"),
                avg_exchange_ratio: avg(rows, "damage_exchange_ratio"),
                avg_mitigation_pct: avg(rows, "avg_overall_mitigation_pct"),
                avg_std_mitigation_pct: avg(rows, "avg_std_mitigation_pct"),
                avg_iso_mitigation_pct: avg(rows, "avg_iso_mitigation_pct"),
                avg_apex_mitigation_pct: avg(rows, "avg_apex_mitigation_pct"),
                avg_crit_rate: avg(rows, "crit_rate_dealt"),
                avg_crit_rate_taken: avg(rows, "crit_rate_taken"),
                avg_attacks_taken: avg(rows, "attacks_taken"),
                avg_shield_damage_taken: avg(rows, "shield_damage_taken"),
                avg_hull_damage_taken: avg(rows, "hull_damage_taken"),
                avg_repair_per_round: avg(rows, "hull_repair_per_round"),
                avg_score: avg(rows, "encounter_score"),
            };
        }

        function inferEffectTags(...values: unknown[]) {
            const haystack = values.map(text).join(" ").toLowerCase();
            const tags = [
                ["hull_breach", /\bhull breach\b/],
                ["burning", /\bburning\b|\bburn\b/],
                ["morale", /\bmorale\b/],
                ["repair", /\brepair\b|\brepaired\b|\bhull restore\b/],
                ["shield", /\bshield\b|\bshp\b/],
                ["hull", /\bhull\b|\bhhp\b/],
                ["mitigation", /\bmitigation\b|\bmitigate\b|\bdefense\b/],
                ["isolytic", /\bisolytic\b|\biso\b/],
                ["apex", /\bapex\b/],
                ["critical", /\bcritical\b|\bcrit\b/],
                ["damage", /\bdamage\b/],
            ] as const;
            return tags.filter(([, pattern]) => pattern.test(haystack)).map(([tag]) => tag);
        }

        function parsedOnlyInsightResponse() {
            const row = db.prepare(`
                SELECT
                    e.id,
                    e.battle_id,
                    e.timestamp AS battle_time,
                    p.parse_version,
                    p.summary_text,
                    p.export_text,
                    p.sections_json,
                    p.analysis_json
                FROM stfc_events e
                LEFT JOIN stfc_parsed_battles p
                    ON p.event_id = e.id
                WHERE e.id = ?
                ${scope.sql}
                LIMIT 1
            `).get(id, ...scope.params) as any;

            if (!row) return null;

            let sections: any = null;
            let analysis: any = null;
            try {
                sections = row.sections_json ? JSON.parse(row.sections_json) : null;
            } catch {
                sections = null;
            }
            try {
                analysis = row.analysis_json ? JSON.parse(row.analysis_json) : null;
            } catch {
                analysis = null;
            }

            const parsedText = text(row.export_text || row.summary_text);
            return {
                mode: "parsed_only",
                data_quality: {
                    scored_evidence_available: false,
                    parsed_text_available: Boolean(parsedText),
                    warning: "This battle is stored, but it does not yet have scored comparison evidence. Use parsed facts, not rankings.",
                },
                battle_facts: {
                    event_id: row.id,
                    battle_id: row.battle_id,
                    battle_time: row.battle_time,
                    player_name: analysis?.players?.initiator ?? analysis?.initiator_name ?? null,
                    ship_name: analysis?.ship_name ?? null,
                    battle_type: analysis?.battle_type ?? null,
                    encounter_family: analysis?.encounter_family ?? null,
                    target_family: analysis?.target_family ?? null,
                    crew: {
                        captain: null,
                        bridge: null,
                        below_deck: null,
                        label: "Open Parsed Details for exact crew seats",
                    },
                    evidence: {
                        parsed_summary: parsedText ? parsedText.slice(0, 6000) : null,
                        parsed_sections: sections,
                    },
                },
                historical_context: {
                    confidence: "low",
                    cohort: { sample_size: 0 },
                    exact_crew: { sample_size: 0 },
                    same_bridge_sample_size: 0,
                    rank: {},
                    deltas_vs_cohort: {},
                    best_similar: [],
                },
                interpretation: {
                    drivers: parsedText
                        ? ["Parsed battle text is available, but scored comparison rows are missing for this battle."]
                        : ["The battle row exists, but parsed human-readable text is missing. Open Parsed Details or rerun parse:missing."],
                    unusually_good: false,
                    likely_variance: false,
                },
                recommendation: {
                    summary: "Use this as a factual battle packet only. Do not rank this battle until scored evidence is populated.",
                    next_test: [
                        "Open Parsed Details to review raw ships, officers, buffs, repairs, mitigation, and rounds.",
                        "Rerun parsing/backfill if this battle should be included in comparisons.",
                    ],
                    hold_constant: [
                        "battle id",
                        "parsed ships and officers",
                        "observed rounds and damage facts",
                    ],
                },
            };
        }

        try {
            const currentScope = parsedAnalysisScope(apiClient,0,id);
            const historyScope = parsedAnalysisScope(apiClient);
            const scoredAccess = analysisAccess(apiClient);
            const sideRows = await readAnalytics(`
                SELECT cb.*, ${crewOutcomeColumns}
                FROM stfc_encounter_scored_battles cb
                WHERE cb.event_id = ?
                  AND cb.event_id IN (${scoredAccess.sql})
                ORDER BY cb.encounter_score DESC
            `, [id, ...scoredAccess.params], undefined, currentScope);

            const owner = db.prepare(`
                SELECT uploader_player_id, uploader_api_client_id
                FROM stfc_events
                WHERE id = ?
                LIMIT 1
            `).get(id) as any;

            const focal = chooseFocalSide(sideRows, owner);
            if (req.query.crewFinder === "1") {
                if (!focal?.player_id) return res.json({ ships: [] });
                const ships = sideRows.filter(r => r.player_id === focal.player_id && r.side === focal.side);
                const keys = [...new Set(ships.map(r => r.comparison_key))];
                const history = await readAnalytics(`
                    SELECT cb.*, ${crewOutcomeColumns}
                    FROM stfc_encounter_scored_battles cb
                    WHERE cb.player_id = ? AND cb.side = ? AND cb.rounds > 0
                      AND cb.comparison_key IN (${keys.map(() => "?").join(",")})
                      AND cb.event_id IN (${scoredAccess.sql})
                    ORDER BY cb.battle_time DESC, cb.event_id DESC
                `, [focal.player_id, focal.side, ...keys, ...scoredAccess.params], undefined, historyScope);
                const unique = new Map(ships.map(r => [r.ship_id, r]));
                return res.json({ ships: Array.from(unique.values(), r => findCrews(r, history as any[])) });
            }


            if (!focal) {
                const fallback = parsedOnlyInsightResponse();
                if (fallback) return res.json(fallback);
                return res.status(404).json({ error: "Battle ID not found" });
            }

            const quality = db.prepare(`
                SELECT *
                FROM stfc_battle_quality
                WHERE event_id = ?
                LIMIT 1
            `).get(id) as any;

            const cohortParams: any[] = [
                text(focal.player_id),
                text(focal.player_name).toLowerCase(),
                text(focal.ship_name).toLowerCase(),
                numberOrNull(focal.ship_level) ?? -1,
                numberOrNull(focal.fleet_grade) ?? -1,
                text(focal.battle_type || focal.encounter_family).toLowerCase(),
                text(focal.target_family || focal.opponent_ship_name || focal.opponent_name).toLowerCase(),
                numberOrNull(focal.opponent_ship_level) ?? -1,
                text(focal.solo_or_group).toLowerCase(),
                ...scoredAccess.params,
            ];

            const cohort = await readAnalytics(`
                SELECT cb.*
                FROM stfc_encounter_scored_battles cb
                WHERE cb.rounds IS NOT NULL
                  AND cb.rounds > 0
                  AND (COALESCE(cb.player_id, '') = ? OR lower(COALESCE(cb.player_name, '')) = ?)
                  AND lower(COALESCE(cb.ship_name, '')) = ?
                  AND COALESCE(cb.ship_level, -1) = ?
                  AND COALESCE(cb.fleet_grade, -1) = ?
                  AND lower(COALESCE(cb.battle_type, cb.encounter_family, '')) = ?
                  AND lower(COALESCE(cb.target_family, cb.opponent_ship_name, cb.opponent_name, '')) = ?
                  AND COALESCE(cb.opponent_ship_level, -1) = ?
                  AND lower(COALESCE(cb.solo_or_group, '')) = ?
                  AND cb.event_id IN (${scoredAccess.sql})
                ORDER BY cb.battle_time DESC, cb.event_id DESC
            `, cohortParams, undefined, historyScope);

            const officerTriggers = db.prepare(`
                SELECT
                    ots.officer_id,
                    COALESCE(ots.officer_name, MAX(oac.officer_name)) AS officer_name,
                    ots.ability_id,
                    COALESCE(ots.ability_name, MAX(oac.ability_name)) AS ability_name,
                    MAX(oac.ability_role) AS ability_role,
                    MAX(oac.ability_text) AS ability_text,
                    ots.trigger_count,
                    ots.first_trigger_round,
                    ots.last_trigger_round,
                    ots.total_value
                FROM stfc_officer_trigger_summary ots
                LEFT JOIN stfc_officer_ability_catalog oac
                  ON oac.ability_id = ots.ability_id
                  OR (ots.ability_id IS NULL AND oac.officer_id = ots.officer_id)
                WHERE ots.event_id = ?
                GROUP BY
                    ots.officer_id,
                    ots.officer_name,
                    ots.ability_id,
                    ots.ability_name,
                    ots.trigger_count,
                    ots.first_trigger_round,
                    ots.last_trigger_round,
                    ots.total_value
                ORDER BY
                    COALESCE(ots.officer_name, MAX(oac.officer_name)) IS NULL,
                    COALESCE(ots.ability_name, MAX(oac.ability_name)) IS NULL,
                    ots.trigger_count DESC,
                    ots.total_value DESC,
                    COALESCE(ots.officer_name, MAX(oac.officer_name))
                LIMIT 30
            `).all(id) as any[];

            const statusEffects = db.prepare(`
                SELECT
                    pe.officer_id,
                    COALESCE(pe.officer_name, MAX(oac.officer_name)) AS officer_name,
                    pe.ability_id,
                    COALESCE(pe.ability_name, MAX(oac.ability_name)) AS ability_name,
                    MAX(oac.ability_text) AS ability_text,
                    COUNT(*) AS event_count,
                    COUNT(DISTINCT pe.round_num) AS active_rounds,
                    MIN(pe.round_num) AS first_round,
                    MAX(pe.round_num) AS last_round,
                    SUM(COALESCE(pe.value, 0)) AS total_value
                FROM stfc_parsed_events pe
                LEFT JOIN stfc_officer_ability_catalog oac
                  ON oac.ability_id = pe.ability_id
                  OR (pe.ability_id IS NULL AND oac.officer_id = pe.officer_id)
                WHERE pe.event_id = ?
                  AND pe.verb IN ('ability', 'status', 'buff', 'debuff', 'repair')
                GROUP BY pe.officer_id, pe.officer_name, pe.ability_id, pe.ability_name
                ORDER BY
                    COALESCE(pe.officer_name, MAX(oac.officer_name)) IS NULL,
                    COALESCE(pe.ability_name, MAX(oac.ability_name)) IS NULL,
                    event_count DESC,
                    total_value DESC
                LIMIT 30
            `).all(id) as any[];

            const repRewards = db.prepare(`
                SELECT
                    COALESCE(faction_name, resource_name, 'Unknown') AS name,
                    resource_id,
                    resource_name,
                    faction_name,
                    direction,
                    SUM(amount) AS amount,
                    COUNT(*) AS rows
                FROM stfc_hostile_rep_gains
                WHERE event_id = ?
                GROUP BY resource_id, resource_name, faction_name, direction
                ORDER BY ABS(SUM(amount)) DESC
                LIMIT 30
            `).all(id) as any[];

            const exactCrewRows = cohort.filter((row) => sameCrew(row, focal));
            const controlledBridgeRows = cohort.filter((row) =>
                text(row.captain_name).toLowerCase() === text(focal.captain_name).toLowerCase()
                && text(row.bridge_crew).toLowerCase() === text(focal.bridge_crew).toLowerCase()
            );
            const cohortSummary = summarizeCohort(cohort);
            const exactCrewSummary = summarizeCohort(exactCrewRows);
            const scoreRank = rank(cohort, "encounter_score", "high");
            const hullRank = rank(cohort, "net_hull_damage_after_repairs", "low");
            const roundsRank = rank(cohort, "rounds", "low");

            const damageDelta = pctChange(focal.damage_dealt_per_round, cohortSummary.avg_damage_dealt_per_round);
            const hullDelta = pctChange(focal.net_hull_damage_after_repairs, cohortSummary.avg_net_hull_damage_after_repairs);
            const mitigationDelta = numberOrNull(focal.avg_overall_mitigation_pct) !== null && cohortSummary.avg_mitigation_pct !== null
                ? Number(focal.avg_overall_mitigation_pct) - Number(cohortSummary.avg_mitigation_pct)
                : null;
            const critDelta = numberOrNull(focal.crit_rate_dealt) !== null && cohortSummary.avg_crit_rate !== null
                ? Number(focal.crit_rate_dealt) - Number(cohortSummary.avg_crit_rate)
                : null;
            const critTakenDelta = numberOrNull(focal.crit_rate_taken) !== null && cohortSummary.avg_crit_rate_taken !== null
                ? Number(focal.crit_rate_taken) - Number(cohortSummary.avg_crit_rate_taken)
                : null;
            const apexMitigationDelta = numberOrNull(focal.avg_apex_mitigation_pct) !== null && cohortSummary.avg_apex_mitigation_pct !== null
                ? Number(focal.avg_apex_mitigation_pct) - Number(cohortSummary.avg_apex_mitigation_pct)
                : null;
            const isoMitigationDelta = numberOrNull(focal.avg_iso_mitigation_pct) !== null && cohortSummary.avg_iso_mitigation_pct !== null
                ? Number(focal.avg_iso_mitigation_pct) - Number(cohortSummary.avg_iso_mitigation_pct)
                : null;

            const isPvp = text(focal.battle_type).toLowerCase() === "pvp";
            const initiatorWin = numberOrNull(quality?.analytics_initiator_wins);
            const shipWin = text(focal.side).toLowerCase() === "initiator"
                ? initiatorWin
                : initiatorWin === null ? null : initiatorWin === 1 ? 0 : 1;
            const playerFinalHhp = numberOrNull(focal.final_hhp);
            const targetFinalHhp = numberOrNull(focal.opponent_final_hhp);
            const playerSurvived = playerFinalHhp !== null ? playerFinalHhp > 0 : null;
            const targetDestroyed = targetFinalHhp !== null ? targetFinalHhp <= 0 : null;
            const exchangeRatio = numberOrNull(focal.damage_exchange_ratio);
            const pvpTradeResult = !isPvp ? null
                : shipWin === 1 && (exchangeRatio ?? 0) >= 1 ? "won_positive_trade"
                    : shipWin === 1 ? "won_expensive_trade"
                        : shipWin === 0 && (exchangeRatio ?? 0) >= 1 ? "lost_positive_trade"
                            : shipWin === 0 ? "lost_negative_trade"
                                : "unknown";

            const drivers: string[] = [];
            if (isPvp) {
                if (shipWin === 1 || targetDestroyed === true) {
                    drivers.push("PvP outcome check: the selected ship appears to have won or destroyed its opponent.");
                } else if (shipWin === 0 || playerSurvived === false) {
                    drivers.push("PvP outcome check: the selected ship lost or was destroyed.");
                } else {
                    drivers.push("PvP outcome check is incomplete; use trade, hull cost, and final hull facts as weak evidence only.");
                }
                if (exchangeRatio !== null && exchangeRatio < 1) drivers.push("Damage trade was negative: your ship took more actual damage than it dealt.");
                if (hullDelta !== null && hullDelta > 25) drivers.push("Survival cost was worse than your comparable PvP average.");
                if (hullDelta !== null && hullDelta < -15) drivers.push("Survival cost was better than your comparable PvP average.");
                if (critTakenDelta !== null && critTakenDelta > 0.08) drivers.push("Opponent crit pressure was higher than your comparable average.");
                if (apexMitigationDelta !== null && apexMitigationDelta > 0.03) drivers.push("Apex mitigation was a strength in this PvP sample.");
                if (isoMitigationDelta !== null && isoMitigationDelta > 0.03) drivers.push("Isolytic mitigation was higher than normal for this PvP cohort.");
                if (damageDelta !== null && damageDelta > 15) drivers.push("Offensive pressure was above your comparable PvP average.");
            } else {
                if (damageDelta !== null && damageDelta > 12) drivers.push("Damage per round was materially above your comparable average.");
                if (hullDelta !== null && hullDelta < -12) drivers.push("Net hull loss was materially better than your comparable average.");
                if (mitigationDelta !== null && mitigationDelta > 0.03) drivers.push("Mitigation was higher than normal for this cohort.");
                if (critDelta !== null && critDelta > 0.08 && damageDelta !== null && damageDelta > 10) drivers.push("Part of the result may be crit variance, so repeat before locking it in.");
            }
            if (officerTriggers.length) {
                const namedTriggers = officerTriggers
                    .filter((row) => text(row.officer_name) && text(row.ability_name))
                    .slice(0, 3)
                    .map((row) => `${row.officer_name} (${row.ability_name})`);
                if (namedTriggers.length) drivers.push(`Observed officer ability activity: ${namedTriggers.join(", ")}.`);
            }
            if (statusEffects.some((row) => inferEffectTags(row.ability_name, row.ability_text).includes("mitigation"))) {
                drivers.push("At least one observed ability event is mitigation or defense related, so mitigation changes may be ability-driven rather than random.");
            }
            if (!drivers.length) drivers.push("No single metric stands out strongly; treat this as a normal result until more comparable battles exist.");

            const resultConfidence = confidence(cohort.length, exactCrewRows.length);
            const recommendations: string[] = [];
            if (cohort.length < 8) {
                recommendations.push("Collect more comparable battles before trusting a ranking; the sample is still thin.");
            }
            if (isPvp) {
                if (shipWin === 0 || playerSurvived === false || targetDestroyed === false) {
                    recommendations.push("Do not recommend this PvP setup yet; first solve survivability or kill confirmation.");
                } else if (exchangeRatio !== null && exchangeRatio < 1) {
                    recommendations.push("This may win, but it is an expensive PvP trade. Keep it only if the goal is burst or kill order, not efficient dueling.");
                } else if (scoreRank.rank !== null && scoreRank.rank <= 3 && cohort.length >= 5) {
                    recommendations.push("This is one of the better observed PvP trades in the cohort; repeat it under the same opponent and buff conditions.");
                } else if (hullDelta !== null && hullDelta > 15) {
                    recommendations.push("Test one survivability slot before changing the bridge crew; the PvP hull cost is the weak point.");
                } else {
                    recommendations.push("Run one controlled PvP repeat before calling this better; keep opponent ship, level, and buff state as close as possible.");
                }
                recommendations.push("For the next PvP test, change only one variable: survivability below deck, crit-pressure control, or Apex/ISO mitigation.");
            } else if (scoreRank.rank !== null && scoreRank.rank <= 3 && cohort.length >= 5) {
                    recommendations.push("Keep this setup for now and repeat it under the same target, ship tier, and buff conditions.");
                } else if (hullDelta !== null && hullDelta > 15) {
                    recommendations.push("Do not treat this as a keeper yet; test one survivability or mitigation slot change while holding the bridge crew fixed.");
            } else {
                recommendations.push("Run a controlled A/B test before changing the bridge crew; below deck is the safer first variable.");
            }
            if (controlledBridgeRows.length >= 4) {
                recommendations.push("Use the same bridge crew and change only one below-deck officer for the next comparison.");
            }

            res.json({
                mode: "scored",
                data_quality: {
                    scored_evidence_available: true,
                    parsed_text_available: true,
                    warning: null,
                },
                battle_facts: {
                    event_id: focal.event_id,
                    battle_id: focal.battle_id,
                    battle_time: focal.battle_time,
                    side: focal.side ?? null,
                    player_name: focal.player_name ?? focal.display_name ?? null,
                    ship_name: focal.ship_name,
                    ship_level: focal.ship_level,
                    fleet_grade: focal.fleet_grade,
                    battle_type: focal.battle_type,
                    encounter_family: focal.encounter_family,
                    target_family: focal.target_family,
                    target_level: focal.opponent_ship_level,
                    solo_or_group: focal.solo_or_group,
                    opponent: {
                        player_name: focal.opponent_name ?? null,
                        ship_name: focal.opponent_ship_name ?? null,
                        ship_level: numberOrNull(focal.opponent_ship_level),
                        fleet_grade: numberOrNull(focal.opponent_fleet_grade),
                    },
                    crew: {
                        captain: focal.captain_name,
                        bridge: focal.bridge_crew,
                        below_deck: focal.below_deck_crew,
                        label: crewLabel(focal),
                    },
                    rounds: numberOrNull(focal.rounds),
                    attacks_dealt: numberOrNull(focal.attacks_dealt),
                    attacks_taken: numberOrNull(focal.attacks_taken),
                    damage_dealt: numberOrNull(focal.damage_dealt_actual),
                    damage_taken: numberOrNull(focal.damage_taken_actual),
                    shield_damage_taken: numberOrNull(focal.shield_damage_taken),
                    hull_damage_taken: numberOrNull(focal.hull_damage_taken),
                    damage_dealt_per_round: numberOrNull(focal.damage_dealt_per_round),
                    damage_taken_per_round: numberOrNull(focal.damage_taken_per_round),
                    exchange_ratio: numberOrNull(focal.damage_exchange_ratio),
                    mitigation_pct: numberOrNull(focal.avg_overall_mitigation_pct),
                    std_mitigation_pct: numberOrNull(focal.avg_std_mitigation_pct),
                    iso_mitigation_pct: numberOrNull(focal.avg_iso_mitigation_pct),
                    apex_mitigation_pct: numberOrNull(focal.avg_apex_mitigation_pct),
                    crit_rate: numberOrNull(focal.crit_rate_dealt),
                    crit_rate_taken: numberOrNull(focal.crit_rate_taken),
                    repair_per_round: numberOrNull(focal.hull_repair_per_round),
                    net_hull_damage_after_repairs: numberOrNull(focal.net_hull_damage_after_repairs),
                    encounter_score: numberOrNull(focal.encounter_score),
                    score_basis: focal.score_basis,
                    pvp: isPvp ? {
                        trade_result: pvpTradeResult,
                        analytics_initiator_wins: initiatorWin,
                        analytics_ship_wins: shipWin,
                        selected_side: focal.side ?? null,
                        player_survived: playerSurvived,
                        opponent_destroyed: targetDestroyed,
                        target_destroyed: targetDestroyed,
                        player_initial_hhp: numberOrNull(focal.initial_hhp),
                        player_final_hhp: playerFinalHhp,
                        target_initial_hhp: numberOrNull(focal.opponent_initial_hhp),
                        target_final_hhp: targetFinalHhp,
                        damage_trade_good: exchangeRatio !== null ? exchangeRatio >= 1 : null,
                        pvp_warning: shipWin === 0 || playerSurvived === false || targetDestroyed === false
                            ? "This PvP sample should not be treated as a successful setup."
                            : exchangeRatio !== null && exchangeRatio < 1
                                ? "This PvP sample may have won, but the damage trade was expensive."
                                : null,
                    } : null,
                    evidence: {
                        officer_triggers: officerTriggers.map((row) => ({
                            officer_id: numberOrNull(row.officer_id),
                            officer_name: row.officer_name ?? null,
                            ability_id: numberOrNull(row.ability_id),
                            ability_name: row.ability_name ?? null,
                            ability_role: row.ability_role ?? null,
                            ability_text: row.ability_text ?? null,
                            trigger_count: numberOrNull(row.trigger_count),
                            first_trigger_round: numberOrNull(row.first_trigger_round),
                            last_trigger_round: numberOrNull(row.last_trigger_round),
                            total_value: numberOrNull(row.total_value),
                            effect_tags: inferEffectTags(row.ability_name, row.ability_text),
                        })),
                        status_effects: statusEffects.map((row) => {
                            const activeRounds = numberOrNull(row.active_rounds);
                            const rounds = Math.max(Number(focal.rounds) || 0, 0);
                            return {
                                officer_id: numberOrNull(row.officer_id),
                                officer_name: row.officer_name ?? null,
                                ability_id: numberOrNull(row.ability_id),
                                ability_name: row.ability_name ?? null,
                                event_count: numberOrNull(row.event_count),
                                active_rounds: activeRounds,
                                first_round: numberOrNull(row.first_round),
                                last_round: numberOrNull(row.last_round),
                                estimated_round_coverage_pct: rounds > 0 && activeRounds !== null ? activeRounds / rounds : null,
                                total_value: numberOrNull(row.total_value),
                                effect_tags: inferEffectTags(row.ability_name, row.ability_text),
                            };
                        }),
                        reputation_rewards: repRewards.map((row) => ({
                            name: row.name,
                            resource_id: numberOrNull(row.resource_id),
                            resource_name: row.resource_name ?? null,
                            faction_name: row.faction_name ?? null,
                            direction: row.direction ?? null,
                            amount: numberOrNull(row.amount),
                            rows: numberOrNull(row.rows),
                        })),
                    },
                },
                historical_context: {
                    confidence: resultConfidence,
                    cohort: cohortSummary,
                    exact_crew: exactCrewSummary,
                    same_bridge_sample_size: controlledBridgeRows.length,
                    rank: {
                        score: scoreRank,
                        hull_efficiency: hullRank,
                        rounds: roundsRank,
                    },
                    deltas_vs_cohort: {
                        damage_per_round_pct: damageDelta,
                        net_hull_damage_pct: hullDelta,
                        mitigation_points: mitigationDelta,
                        crit_rate_points: critDelta,
                        crit_rate_taken_points: critTakenDelta,
                        apex_mitigation_points: apexMitigationDelta,
                        iso_mitigation_points: isoMitigationDelta,
                    },
                    best_similar: cohort
                        .filter((row) => Number.isFinite(Number(row.encounter_score)))
                        .sort((a, b) => Number(b.encounter_score) - Number(a.encounter_score))
                        .slice(0, 3)
                        .map((row) => ({
                            event_id: row.event_id,
                            battle_time: row.battle_time,
                            crew: crewLabel(row),
                            score: numberOrNull(row.encounter_score),
                            rounds: numberOrNull(row.rounds),
                            net_hull_damage_after_repairs: numberOrNull(row.net_hull_damage_after_repairs),
                        })),
                },
                interpretation: {
                    drivers,
                    unusually_good: scoreRank.rank !== null && scoreRank.rank <= Math.max(1, Math.ceil(scoreRank.sample_size * 0.15)),
                    likely_variance: critDelta !== null && critDelta > 0.08 && cohort.length < 20,
                },
                recommendation: {
                    summary: recommendations[0],
                    next_test: recommendations.slice(1),
                    hold_constant: [
                        "same player and ship",
                        "same ship level and tier",
                        "same target family and level",
                        "same bridge crew unless the test is explicitly bridge-focused",
                        ...(isPvp ? [
                            "same opponent ship and level where possible",
                            "same PvP role: attacker, defender, or retaliation",
                            "same PvP buff state and territory or alliance combat buffs",
                        ] : []),
                        "same forbidden tech, exocomps, and territory or alliance buffs where possible",
                    ],
                },
            });
        } catch (error) {
            if (error instanceof ReadQueryWarming || error instanceof ReadQueryUnavailable) throw error;
            console.error("Battle insight failed:", error);
            res.status(500).json({ error: "Could not build battle insight" });
        }
    }));

    app.get("/battles/:id", requireApiClient, (req, res) => {
        const { id } = req.params;
        const scope = eventAllianceScope("e", res.locals.apiClient as ApiClient | undefined);

        const row = db.prepare(`
            SELECT
                e.id,
                e.raw_json,
                e.timestamp as battle_time,
                p.parse_version,
                p.summary_text,
                p.export_text,
                p.sections_json,
                p.analysis_json
            FROM stfc_events e
            LEFT JOIN stfc_parsed_battles p
                ON p.event_id = e.id
            WHERE e.id = ?
            ${scope.sql}
        `).get(id, ...scope.params) as any;

        if (!row) {
            return res.status(404).json({ error: "Battle ID not found" });
        }

        let parsedData: any = null;
        try {
            parsedData = JSON.parse(row.raw_json);
        } catch {
            parsedData = null;
        }

        res.json({
            id: row.id,
            battle_time: row.battle_time,
            raw_json: row.raw_json,
            data: parsedData,
            parse_version: row.parse_version ?? null,
            summary_text: row.summary_text ?? null,
            export_text: row.export_text ?? null,
            human_text: row.export_text ?? row.summary_text ?? null,
            sections_json: row.sections_json ?? null,
            analysis_json: row.analysis_json ?? null,
            analysis_exists: !!row.analysis_json,
        });
    });

    app.get("/battles/:id/human-text", requireApiClient, (req, res) => {
        const { id } = req.params;
        const scope = eventAllianceScope("e", res.locals.apiClient as ApiClient | undefined);

        const row = db.prepare(`
            SELECT
                e.id,
                p.export_text,
                p.summary_text
            FROM stfc_events e
            LEFT JOIN stfc_parsed_battles p
                ON p.event_id = e.id
            WHERE e.id = ?
            ${scope.sql}
        `).get(id, ...scope.params) as any;

        if (!row) {
            return res.status(404).type("text/plain").send("Battle ID not found");
        }

        const humanText = row.export_text ?? row.summary_text;
        if (!humanText) {
            return res.status(404).type("text/plain").send("Human-readable parse text has not been saved yet");
        }

        res.type("text/plain").send(humanText);
    });

    app.get("/battles/:id/officers", requireApiClient, (req, res) => {
        const { id } = req.params;
        const scope = eventAllianceScope("stfc_events", res.locals.apiClient as ApiClient | undefined);
        function getOfficerName(officerId: number | null | undefined): string | null {
            if (!officerId) return null;

            const gd: any = gameData as any;

            return (
                gd?.officersById?.[officerId]?.officerName ??
                gd?.officersById?.[officerId]?.name ??
                gd?.officers?.[officerId]?.officerName ??
                gd?.officers?.[officerId]?.name ??
                null
            );
        }
        try {
            const row = db.prepare(`
            SELECT raw_json
            FROM stfc_events
            WHERE id = ?
            ${scope.sql}
        `).get(id, ...scope.params) as any;

            if (!row) {
                return res.status(404).json({ error: "Battle ID not found" });
            }

            let parsed: any;
            try {
                parsed = JSON.parse(row.raw_json);
            } catch {
                return res.status(500).json({ error: "Invalid raw_json" });
            }

            const journal = parsed?.journal ?? parsed;

            const output: any[] = [];

            function pushSide(side: "initiator" | "target", fleetData: any) {
                if (!fleetData?.fleets_officers || typeof fleetData.fleets_officers !== "object") {
                    return;
                }

                for (const [fleetKey, officers] of Object.entries(fleetData.fleets_officers)) {
                    if (!Array.isArray(officers)) continue;

                    officers.forEach((officer: any, index: number) => {
                        if (!officer) return;

                        const officerName =
                            gameData?.officers?.[officer.id]?.name ??
                            gameData?.officersById?.[officer.id]?.name ??
                            null;

                        output.push({
                            event_id: Number(id),
                            side,
                            fleet_key: fleetKey,
                            slot_index: index + 1,
                            slot_label:
                                index === 0
                                    ? "captain"
                                    : index === 1
                                        ? "bridge 1"
                                        : index === 2
                                            ? "bridge 2"
                                            : `below deck ${index - 2}`,
                            is_bridge: index < 3,
                            officer_id: officer.id ?? null,
                            officer_name: officerName,
                            level: officer.level ?? null,
                            rank: officer.rank ?? null,
                        });
                    });
                }
            }

            pushSide("initiator", journal?.initiator_fleet_data);
            pushSide("target", journal?.target_fleet_data);

            res.json(output);
        } catch (err) {
            console.error("Failed to fetch battle officers:", err);
            res.status(500).json({ error: "Failed to fetch battle officers" });
        }
    });

    app.get("/battles", requireApiClient, (req, res) => {
        try {
            const limit = req.query.limit ? Number(req.query.limit) : 10;
            const scope = eventAllianceScope("e", res.locals.apiClient as ApiClient | undefined);

            const battles = db.prepare(`
            SELECT
                e.id,
                e.raw_json,
                e.timestamp as battle_time,
                json_extract(e.raw_json, '$.journal.target_id') AS target_id,
                json_extract(e.raw_json, '$.journal.attacker.name') AS attacker_name,
                json_extract(e.raw_json, '$.journal.defender.name') AS defender_name,
                CASE
                    WHEN json_extract(e.raw_json, '$.journal.target_id') IS NOT NULL
                    THEN json_extract(
                        e.raw_json,
                        '$.names.' || json_quote(json_extract(e.raw_json, '$.journal.target_id')) || '.name'
                    )
                    ELSE NULL
                END AS names_target_name,
                CASE
                    WHEN json_extract(e.raw_json, '$.journal.target_id') IS NOT NULL
                    THEN json_extract(
                        e.raw_json,
                        '$.names.' || json_quote(json_extract(e.raw_json, '$.journal.target_id')) || '.alliance_tag'
                    )
                    ELSE NULL
                END AS names_target_alliance_tag,
                CASE
                    WHEN json_extract(e.raw_json, '$.journal.target_id') IS NOT NULL
                    THEN json_extract(
                        e.raw_json,
                        '$.names.' || json_quote(json_extract(e.raw_json, '$.journal.target_id')) || '.alliance_name'
                    )
                    ELSE NULL
                END AS names_target_alliance_name,
                p.parse_version,
                p.summary_text,
                p.export_text,
                p.sections_json,
                p.analysis_json
            FROM stfc_events e
            LEFT JOIN stfc_parsed_battles p
                ON p.event_id = e.id
            WHERE 1 = 1
            ${scope.sql}
            ORDER BY e.id DESC
            LIMIT ?
        `).all(...scope.params, limit) as any[];

            const cleanResults = battles.map((row) => {
                let parsedData: any = null;
                try {
                    parsedData = JSON.parse(row.raw_json);
                } catch {
                    parsedData = null;
                }

                const displayNames = getBattleDisplayLabels(parsedData);

                return {
                    id: row.id,
                    battle_time: row.battle_time,
                    raw_json: row.raw_json,
                    data: parsedData,
                    target_id: row.target_id ?? null,
                    attacker_name: row.attacker_name ?? null,
                    defender_name: row.defender_name ?? null,
                    names_target_name: row.names_target_name ?? null,
                    names_target_alliance_tag: row.names_target_alliance_tag ?? null,
                    names_target_alliance_name: row.names_target_alliance_name ?? null,
                    display_attacker: displayNames.attacker,
                    display_defender: displayNames.defender,
                    parse_version: row.parse_version ?? null,
                    summary_text: row.summary_text ?? null,
                    export_text: row.export_text ?? null,
                    human_text: row.export_text ?? row.summary_text ?? null,
                    sections_json: row.sections_json ?? null,
                    analysis_json: row.analysis_json ?? null,
                    summary_exists: !!row.summary_text,
                    analysis_exists: !!row.analysis_json,
                };
            });

            res.json(cleanResults);
        } catch (err) {
            console.error("Failed to fetch battles:", err);
            res.status(500).json({ error: "Failed to fetch battles" });
        }
    });

    app.get("/battle-summaries/recent", requireApiClient, (req, res) => {
        try {
            const limit = Math.max(1, Math.min(req.query.limit ? Number(req.query.limit) : 20, 100));
            const scope = eventAllianceScope("e", res.locals.apiClient as ApiClient | undefined);

            const rows = db.prepare(`
                SELECT
                    e.id,
                    e.raw_json,
                    e.timestamp AS battle_time,
                    e.battle_id,
                    p.parse_version,
                    p.rounds,
                    p.sub_rounds,
                    p.attacks,
                    p.parse_error
                FROM stfc_events e
                LEFT JOIN stfc_parsed_battles p
                    ON p.event_id = e.id
                WHERE 1 = 1
                ${scope.sql}
                ORDER BY e.id DESC
                LIMIT ?
            `).all(...scope.params, limit) as any[];

            const attackSummary = db.prepare(`
                SELECT
                    COUNT(*) AS attack_events,
                    SUM(CASE WHEN crit = 1 THEN 1 ELSE 0 END) AS crit_events,
                    AVG(
                        CASE
                            WHEN (
                                COALESCE(damage_to_shp, 0)
                                + COALESCE(damage_to_hhp, 0)
                                + COALESCE(damage_std_mitigated, 0)
                                + COALESCE(damage_iso_mitigated, 0)
                                + COALESCE(damage_apex_mitigated, 0)
                            ) > 0
                            THEN 1 - (
                                (COALESCE(damage_to_shp, 0) + COALESCE(damage_to_hhp, 0))
                                / (
                                    COALESCE(damage_to_shp, 0)
                                    + COALESCE(damage_to_hhp, 0)
                                    + COALESCE(damage_std_mitigated, 0)
                                    + COALESCE(damage_iso_mitigated, 0)
                                    + COALESCE(damage_apex_mitigated, 0)
                                )
                            )
                            ELSE NULL
                        END
                    ) AS avg_overall_mitigation_pct
                FROM stfc_parsed_events
                WHERE event_id = ?
                  AND verb = 'attack'
            `);
            const repairSummary = db.prepare(`
                SELECT
                    COUNT(*) AS repair_events,
                    COUNT(DISTINCT round_num) AS repair_rounds,
                    COALESCE(SUM(value), 0) AS total_repair
                FROM stfc_parsed_events
                WHERE event_id = ?
                  AND verb = 'hull_repair'
            `);
            const shipSummary = db.prepare(`
                SELECT COUNT(*) AS ship_count
                FROM stfc_parsed_ships
                WHERE event_id = ?
            `);
            const roundSummary = db.prepare(`
                SELECT
                    COUNT(DISTINCT round_num) AS rounds,
                    COUNT(DISTINCT CASE
                        WHEN subround_num IS NOT NULL AND subround_num > 0
                        THEN printf('%s:%s', round_num, subround_num)
                    END) AS sub_rounds
                FROM stfc_parsed_events
                WHERE event_id = ?
                  AND round_num IS NOT NULL
            `);
            const shipHullRows = db.prepare(`
                SELECT
                    side,
                    display_name,
                    player_name,
                    ship_name,
                    player_id,
                    hull_id,
                    ship_level,
                    max_hhp
                FROM stfc_parsed_ships
                WHERE event_id = ?
            `);

            const results = rows.map((row) => {
                let parsedData: any = null;
                try {
                    parsedData = JSON.parse(row.raw_json);
                } catch {
                    parsedData = null;
                }

                const shipRows = shipHullRows.all(row.id) as any[];
                const displayNames = getBattleDisplayLabels(parsedData, shipRows);
                const attacks = attackSummary.get(row.id) as any;
                const repairs = repairSummary.get(row.id) as any;
                const ships = shipSummary.get(row.id) as any;
                const eventRounds = roundSummary.get(row.id) as any;
                const hullAboveBase = summarizeHullAboveBase(shipRows);
                const shipVisuals = summarizeShipVisuals(shipRows);
                const roundsFromEvents = Number(eventRounds?.rounds);
                const roundsFromParsedBattle = Number(row.rounds);
                const rounds = roundsFromEvents > 0 ? roundsFromEvents : roundsFromParsedBattle;
                const totalRepair = Number(repairs?.total_repair ?? 0);

                return {
                    id: row.id,
                    battle_id: row.battle_id ?? parsedData?.journal?.battle_id ?? null,
                    battle_time: row.battle_time,
                    display_attacker: displayNames.attacker,
                    display_defender: displayNames.defender,
                    parse_version: row.parse_version ?? null,
                    parse_error: row.parse_error ?? null,
                    parsed: !!row.parse_version && !row.parse_error,
                    rounds: Number.isFinite(rounds) ? rounds : null,
                    sub_rounds: Number(eventRounds?.sub_rounds) || Number(row.sub_rounds) || null,
                    attacks: Number(row.attacks) || Number(attacks?.attack_events) || 0,
                    attack_events: Number(attacks?.attack_events) || 0,
                    crit_events: Number(attacks?.crit_events) || 0,
                    crit_rate: attacks?.attack_events ? Number(attacks.crit_events) / Number(attacks.attack_events) : null,
                    avg_overall_mitigation_pct: attacks?.avg_overall_mitigation_pct ?? null,
                    repair_events: Number(repairs?.repair_events) || 0,
                    repair_rounds: Number(repairs?.repair_rounds) || 0,
                    total_repair: totalRepair,
                    avg_repair_per_round:
                        Number.isFinite(rounds) && rounds > 0
                            ? totalRepair / rounds
                            : null,
                    ship_count: Number(ships?.ship_count) || 0,
                    ship_visuals: shipVisuals,
                    ...hullAboveBase,
                };
            });

            res.json(results);
        } catch (err) {
            console.error("Failed to fetch recent battle summary:", err);
            res.status(500).json({ error: "Failed to fetch recent battle summary" });
        }
    });

    app.get("/battle-summaries/search", requireApiClient, (req, res) => {
        try {
            const player = String(req.query.player ?? "").trim();
            const scan = Math.max(1, Math.min(req.query.scan ? Number(req.query.scan) : 250, 10000));
            const limit = Math.max(1, Math.min(req.query.limit ? Number(req.query.limit) : 50, 250));
            const scope = eventAllianceScope("e", res.locals.apiClient as ApiClient | undefined);

            if (!player) {
                return res.status(400).json({ error: "player query is required" });
            }

            const rows = db.prepare(`
                SELECT
                    e.id,
                    e.raw_json,
                    e.timestamp AS battle_time,
                    e.battle_id,
                    p.parse_version,
                    p.rounds,
                    p.sub_rounds,
                    p.attacks,
                    p.parse_error
                FROM stfc_events e
                LEFT JOIN stfc_parsed_battles p
                    ON p.event_id = e.id
                WHERE 1 = 1
                ${scope.sql}
                ORDER BY e.id DESC
                LIMIT ?
            `).all(...scope.params, scan) as any[];

            const attackSummary = db.prepare(`
                SELECT
                    COUNT(*) AS attack_events,
                    SUM(CASE WHEN crit = 1 THEN 1 ELSE 0 END) AS crit_events,
                    AVG(
                        CASE
                            WHEN (
                                COALESCE(damage_to_shp, 0)
                                + COALESCE(damage_to_hhp, 0)
                                + COALESCE(damage_std_mitigated, 0)
                                + COALESCE(damage_iso_mitigated, 0)
                                + COALESCE(damage_apex_mitigated, 0)
                            ) > 0
                            THEN 1 - (
                                (COALESCE(damage_to_shp, 0) + COALESCE(damage_to_hhp, 0))
                                / (
                                    COALESCE(damage_to_shp, 0)
                                    + COALESCE(damage_to_hhp, 0)
                                    + COALESCE(damage_std_mitigated, 0)
                                    + COALESCE(damage_iso_mitigated, 0)
                                    + COALESCE(damage_apex_mitigated, 0)
                                )
                            )
                            ELSE NULL
                        END
                    ) AS avg_overall_mitigation_pct
                FROM stfc_parsed_events
                WHERE event_id = ?
                  AND verb = 'attack'
            `);
            const repairSummary = db.prepare(`
                SELECT
                    COUNT(*) AS repair_events,
                    COUNT(DISTINCT round_num) AS repair_rounds,
                    COALESCE(SUM(value), 0) AS total_repair
                FROM stfc_parsed_events
                WHERE event_id = ?
                  AND verb = 'hull_repair'
            `);
            const shipSummary = db.prepare(`
                SELECT COUNT(*) AS ship_count
                FROM stfc_parsed_ships
                WHERE event_id = ?
            `);
            const roundSummary = db.prepare(`
                SELECT
                    COUNT(DISTINCT round_num) AS rounds,
                    COUNT(DISTINCT CASE
                        WHEN subround_num IS NOT NULL AND subround_num > 0
                        THEN printf('%s:%s', round_num, subround_num)
                    END) AS sub_rounds
                FROM stfc_parsed_events
                WHERE event_id = ?
                  AND round_num IS NOT NULL
            `);
            const shipHullRows = db.prepare(`
                SELECT
                    side,
                    display_name,
                    player_name,
                    ship_name,
                    player_id,
                    hull_id,
                    ship_level,
                    max_hhp
                FROM stfc_parsed_ships
                WHERE event_id = ?
            `);

            const results: any[] = [];
            for (const row of rows) {
                let parsedData: any = null;
                try {
                    parsedData = JSON.parse(row.raw_json);
                } catch {
                    parsedData = null;
                }

                const shipRows = shipHullRows.all(row.id) as any[];
                const displayNames = getBattleDisplayLabels(parsedData, shipRows);
                const matchedPlayers = matchingPlayerNames(player, displayNames, shipRows);
                if (!matchedPlayers.length) continue;

                const attacks = attackSummary.get(row.id) as any;
                const repairs = repairSummary.get(row.id) as any;
                const ships = shipSummary.get(row.id) as any;
                const eventRounds = roundSummary.get(row.id) as any;
                const hullAboveBase = summarizeHullAboveBase(shipRows);
                const shipVisuals = summarizeShipVisuals(shipRows);
                const roundsFromEvents = Number(eventRounds?.rounds);
                const roundsFromParsedBattle = Number(row.rounds);
                const rounds = roundsFromEvents > 0 ? roundsFromEvents : roundsFromParsedBattle;
                const totalRepair = Number(repairs?.total_repair ?? 0);

                results.push({
                    id: row.id,
                    battle_id: row.battle_id ?? parsedData?.journal?.battle_id ?? null,
                    battle_time: row.battle_time,
                    display_attacker: displayNames.attacker,
                    display_defender: displayNames.defender,
                    matched_players: matchedPlayers,
                    parse_version: row.parse_version ?? null,
                    parse_error: row.parse_error ?? null,
                    parsed: !!row.parse_version && !row.parse_error,
                    rounds: Number.isFinite(rounds) ? rounds : null,
                    sub_rounds: Number(eventRounds?.sub_rounds) || Number(row.sub_rounds) || null,
                    attacks: Number(row.attacks) || Number(attacks?.attack_events) || 0,
                    attack_events: Number(attacks?.attack_events) || 0,
                    crit_events: Number(attacks?.crit_events) || 0,
                    crit_rate: attacks?.attack_events ? Number(attacks.crit_events) / Number(attacks.attack_events) : null,
                    avg_overall_mitigation_pct: attacks?.avg_overall_mitigation_pct ?? null,
                    repair_events: Number(repairs?.repair_events) || 0,
                    repair_rounds: Number(repairs?.repair_rounds) || 0,
                    total_repair: totalRepair,
                    avg_repair_per_round:
                        Number.isFinite(rounds) && rounds > 0
                            ? totalRepair / rounds
                            : null,
                    ship_count: Number(ships?.ship_count) || 0,
                    ship_visuals: shipVisuals,
                    ...hullAboveBase,
                });

                if (results.length >= limit) break;
            }

            res.json({
                query: player,
                scanned: rows.length,
                count: results.length,
                results,
            });
        } catch (err) {
            console.error("Failed to search battle summaries:", err);
            res.status(500).json({ error: "Failed to search battle summaries" });
        }
    });


    app.post("/ingest", requireApiClient, async (req, res) => {
        try {
            const result = await ingestRequestBody(req.body, res.locals.apiClient as ApiClient | undefined);
            res.status(result.ok ? 200 : 400).json(result);
        } catch (err) {
            console.error("Ingest failed:", err);
            res.status(500).json({ error: err instanceof Error ? err.message : "Ingest failed" });
        }
    });

    app.post("/submit", requireApiClient, async (req, res) => {
        try {
            const result = await submitPayloads(req.body, res.locals.apiClient as ApiClient | undefined);
            res.status(result.ok ? (result.accepted ? 202 : 200) : 400).json(result);
        } catch (err) {
            console.error("Submit failed:", err);
            res.status(500).json({ error: err instanceof Error ? err.message : "Submit failed" });
        }
    });

    app.post("/events", requireApiClient, async (req, res) => {
        try {
            const result = await ingestRequestBody(req.body, res.locals.apiClient as ApiClient | undefined);
            res.status(result.ok ? 200 : 400).json(result);
        } catch (err) {
            console.error("Events ingest failed:", err);
            res.status(500).json({ error: err instanceof Error ? err.message : "Events ingest failed" });
        }
    });

    app.post("/parse-missing", requireApiClient, async (req, res) => {
        const fromId = Number(req.body?.from_id ?? 1);
        const toId = req.body?.to_id === undefined ? Number.MAX_SAFE_INTEGER : Number(req.body.to_id);
        const limit = Math.max(1, Math.min(Number(req.body?.limit ?? 50), 500));

        const rows = db.prepare(`
            SELECT e.id, e.raw_json
            FROM stfc_events e
            LEFT JOIN stfc_parsed_battles pb ON pb.event_id = e.id
            WHERE e.id >= ?
              AND e.id <= ?
              AND pb.event_id IS NULL
            ORDER BY e.id
            LIMIT ?
        `).all(fromId, toId, limit) as any[];

        const results: any[] = [];
        for (const row of rows) {
            try {
                const raw = JSON.parse(row.raw_json);
                const parsed = await parseWithFrontendParser(raw);
                saveFrontendParse(Number(row.id), { parsed_json: parsed });
                results.push({ id: row.id, ok: true });
            } catch (err) {
                results.push({
                    id: row.id,
                    ok: false,
                    error: err instanceof Error ? err.message : String(err),
                });
            }
        }
        const parsedIds = results.filter((row) => row.ok).map((row) => Number(row.id));
        if (parsedIds.length) queueDerivedRefresh(parsedIds, 250);

        res.json({
            ok: true,
            scanned: rows.length,
            parsed: results.filter((row) => row.ok).length,
            failed: results.filter((row) => !row.ok).length,
            results,
        });
    });

    app.post("/battles", requireApiClient, (req, res) => {
        const { id, parsed_json, summary, export_text, sections, analysis_json } = req.body;

        if (!id) {
            return res.status(400).json({ error: "Missing id" });
        }

        try {
            saveFrontendParse(Number(id), {
                parsed_json,
                summary,
                export_text,
                sections,
                analysis_json,
            });
            queueDerivedRefresh(Number(id), 250);

            res.json({ ok: true });
        } catch (err) {
            console.error("Failed to save parsed battle:", err);
            res.status(500).json({ error: "Failed to save parsed battle" });
        }
    });

    return app;
};
