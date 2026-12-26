import fs, { mkdirSync } from "fs";
import path from "path";
import fetch from "node-fetch";
// --------------------------------------------------------------------------------------------------------------------
// Settings
// --------------------------------------------------------------------------------------------------------------------
const apiHost = "https://data.stfc.space/";
const apiLanguage = "en"; // For now only one language supported
const verbose = process.env.STFC_LOADER_VERBOSE === "1";
const detailConcurrency = Number(process.env.STFC_DETAIL_CONCURRENCY ?? 24);
const eventWindowDays = Number(process.env.STFC_EVENT_WINDOW_DAYS ?? 30);
const eventLookbackDays = Number(process.env.STFC_EVENT_LOOKBACK_DAYS ?? 7);
// --------------------------------------------------------------------------------------------------------------------
// Types
// --------------------------------------------------------------------------------------------------------------------
// --------------------------------------------------------------------------------------------------------------------
// Implementation
// --------------------------------------------------------------------------------------------------------------------
async function loadVersion() {
    const url = apiHost + "version.txt";
    console.info(`Fetching version from ${url}`);
    return fetch(url).then((res) => res.text());
}
async function doFetch(url) {
    try {
        const res = await fetch(url);
        if (!res.ok) {
            throw new Error(`HTTP ${res.status}`);
        }
        return await res.json();
    }
    catch (e) {
        console.warn(`Skipping ${url}: ${e instanceof Error ? e.message : e}`);
        return undefined;
    }
}
async function loadJson(version, outPath, endpoint) {
    const cacheFilePath = `${outPath}/${endpoint}.json`;
    mkdirSync(path.dirname(cacheFilePath), { recursive: true });
    if (fs.existsSync(cacheFilePath)) {
        if (verbose) {
            console.info(`Loading /${endpoint}... (cached)`);
        }
        const fileContent = fs.readFileSync(cacheFilePath, {
            encoding: "utf-8",
        });
        const data = JSON.parse(fileContent);
        if (data === null) {
            fs.unlinkSync(cacheFilePath);
            return loadJson(version, outPath, endpoint);
        }
        return data;
    }
    else {
        if (verbose) {
            console.info(`Loading /${endpoint}...`);
        }
        const url = `${apiHost}${endpoint}.json?version=${version}`;
        const data = (await doFetch(url));
        if (data !== undefined && data !== null) {
            const fileContent = JSON.stringify(data, undefined, "  ");
            fs.writeFileSync(cacheFilePath, fileContent);
        }
        return data;
    }
}
async function loadJson2(data, endpoint, dataPath) {
    const version = data.version;
    const outPath = `../data/${version}`;
    const result = await loadJson(version, outPath, endpoint);
    const target = dataPath.slice(0, -1).reduce((prev, field) => {
        prev[field] = prev[field] || {};
        return prev[field];
    }, data);
    target[dataPath[dataPath.length - 1]] = result;
    return result;
}
function formatDateTimeForStfcSpace(date) {
    return date.toISOString().replace("T", " ").slice(0, 19);
}
function dateKey(date) {
    return date.toISOString().slice(0, 10);
}
function addDays(date, days) {
    const next = new Date(date);
    next.setUTCDate(next.getUTCDate() + days);
    return next;
}
function titleMapFromTranslations(translations) {
    const map = new Map();
    if (!Array.isArray(translations))
        return map;
    for (const row of translations) {
        if (!row || typeof row !== "object")
            continue;
        if (row.key && row.key !== "title")
            continue;
        if (row.id && row.text)
            map.set(String(row.id), String(row.text));
    }
    return map;
}
async function loadEventCalendar(content, outPath) {
    const now = new Date();
    const from = process.env.STFC_EVENT_WINDOW_FROM
        ? new Date(process.env.STFC_EVENT_WINDOW_FROM)
        : addDays(now, -eventLookbackDays);
    const to = process.env.STFC_EVENT_WINDOW_TO
        ? new Date(process.env.STFC_EVENT_WINDOW_TO)
        : addDays(now, eventWindowDays);
    if (Number.isNaN(from.getTime()) || Number.isNaN(to.getTime())) {
        console.warn("Skipping STFC event calendar because the configured date window is invalid.");
        return;
    }
    const fromParam = encodeURIComponent(formatDateTimeForStfcSpace(from));
    const toParam = encodeURIComponent(formatDateTimeForStfcSpace(to));
    const indexUrl = `${apiHost}events/events.index.json?version=${content.version}&from=${fromParam}&to=${toParam}&page=0&category=-1&resource=-1`;
    const index = await doFetch(indexUrl);
    const titleMap = titleMapFromTranslations(content.translations?.event_titles);
    const byEvent = new Map();
    if (!index || typeof index !== "object") {
        console.warn("Skipping STFC event calendar because events.index.json did not return an object.");
        return;
    }
    const fromMs = from.getTime();
    const toMs = to.getTime();
    const dayEntries = Object.entries(index)
        .map(([snapshot, info]) => ({ snapshot, info }))
        .filter(({ snapshot, info }) => {
        if (!info?.event?.length)
            return false;
        return true;
    })
        .sort((a, b) => a.snapshot.localeCompare(b.snapshot));
    console.info(`Loading STFC event calendar ${dateKey(from)} -> ${dateKey(to)} from ${dayEntries.length} snapshot day(s).`);
    for (const { snapshot } of dayEntries) {
        const rows = await loadJson(content.version, outPath, `events/${snapshot}/summary`);
        if (!Array.isArray(rows))
            continue;
        for (const row of rows) {
            if (!row || typeof row !== "object")
                continue;
            const startsAt = typeof row.start === "number" ? new Date(row.start * 1000) : null;
            const endsAt = typeof row.end === "number" ? new Date(row.end * 1000) : null;
            if (!startsAt || !endsAt || Number.isNaN(startsAt.getTime()) || Number.isNaN(endsAt.getTime()))
                continue;
            if (endsAt.getTime() < fromMs || startsAt.getTime() > toMs)
                continue;
            const id = String(row.id ?? "");
            if (!id)
                continue;
            const key = `${id}:${row.start}:${row.end}:${row.bucket ?? ""}`;
            byEvent.set(key, {
                id,
                title: titleMap.get(id) ?? id,
                starts_at: startsAt.toISOString(),
                ends_at: endsAt.toISOString(),
                type: row.type ?? null,
                bucket: row.bucket ?? null,
                art: row.art ?? null,
                resources: Array.isArray(row.resources) ? row.resources : [],
                snapshot,
                url: `https://stfc.space/events/${id}`,
                raw: row,
            });
        }
    }
    content.events = {
        fetched_at: new Date().toISOString(),
        source: "data.stfc.space",
        from: from.toISOString(),
        to: to.toISOString(),
        index,
        calendar: [...byEvent.values()].sort((a, b) => {
            const byStart = String(a.starts_at).localeCompare(String(b.starts_at));
            return byStart || String(a.title).localeCompare(String(b.title));
        }),
    };
    console.info(`Loaded ${content.events.calendar.length} STFC event calendar row(s).`);
}
async function loadDetails(content, summary, list, concurrency) {
    content[summary] = content[summary] || {};
    let nextIndex = 0;
    let completed = 0;
    async function worker() {
        while (nextIndex < list.length) {
            const index = nextIndex++;
            const item = list[index];
            const result = await loadJson(content.version, `../data/${content.version}`, `${summary}/${item.id}`);
            if (result !== undefined && result !== null) {
                content[summary][item.id] = result;
            }
            completed++;
            if (completed % 100 === 0 || completed === list.length) {
                console.info(`Loaded ${summary} details ${completed}/${list.length}`);
            }
        }
    }
    const workerCount = Math.max(1, Math.min(concurrency, list.length));
    await Promise.all(Array.from({ length: workerCount }, () => worker()));
}
async function main() {
    console.info(`Loading STFC data from ${apiHost}`);
    const version = await loadVersion();
    console.info(`Database version ${version}`);
    const outPath = `../data/${version}`;
    console.info(`Base output path: ${outPath}`);
    mkdirSync(outPath, { recursive: true });
    fs.writeFileSync(`${outPath}/version.json`, version);
    const content = {
        version,
    };
    // Download all translations
    const translations = [
        "officers",
        "officer_names",
        "officer_flavor_text",
        "officer_buffs",
        "research",
        "traits",
        "starbase_modules",
        "ship_components",
        "consumables",
        "systems",
        "factions",
        "mission_titles",
        "blueprints",
        "ship_buffs",
        "forbidden_tech",
        "navigation",
        "loyalty",
        "player_avatars",
        "materials",
        "ships",
        "event_titles",
    ];
    for (const translation of translations) {
        await loadJson2(content, `translations/${apiLanguage}/${translation}`, ["translations", translation]);
    }
    await loadEventCalendar(content, outPath);
    const summaries = [
        { name: "officer", load_details: true },
        { name: "ship", load_details: true },
        { name: "skins", load_details: false },
        { name: "research", load_details: true },
        { name: "system", load_details: true },
        { name: "building", load_details: true },
        { name: "hostile", load_details: true },
        { name: "consumable", load_details: false },
        // {name: "mission", load_details: -- we don't care about these
        { name: "forbidden_tech", load_details: true },
        { name: "resource", load_details: false },
    ];
    // Replace your summary loop (around line 140) with this safety check:
    for (const summaryRow of summaries) {
        const summary = summaryRow.name;
        const shouldLoadDetails = summaryRow.load_details;
        const list = await loadJson2(content, `${summary}/summary`, [summary + "_summary"]);
        // CRITICAL FIX: Ensure 'list' is actually an array before looping
        if (shouldLoadDetails && Array.isArray(list)) {
            await loadDetails(content, summary, list, detailConcurrency);
        }
        else if (shouldLoadDetails) {
            console.warn(`Skipping details for ${summary} because summary is not an array.`);
        }
    }
    console.info(`Writing all.json file to ${outPath}`);
    fs.writeFileSync(`${outPath}/all.json`, JSON.stringify(content));
    fs.writeFileSync(`${outPath}/all-pretty.json`, JSON.stringify(content, undefined, "  "));
}
main();
