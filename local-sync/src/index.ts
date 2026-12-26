// index.ts
import "./env";
import { initDb } from "./db";
import { createApi, publishDueTerritoryReminders } from "./api";
import { maintenance } from "./maintenance";
import { startTcpBridge } from "./tcpBridge";
import { syncOfficialNews } from "./news";

const PORT = Number(process.env.STFC_SYNC_PORT ?? 8787);
const HOST = process.env.STFC_SYNC_HOST ?? "127.0.0.1";
const POLL_MS = Number(process.env.STFC_POLL_MS ?? 5000);
const IDLE_POLL_MS = Number(process.env.STFC_IDLE_POLL_MS ?? 30000);
const NEWS_SYNC_MS = Number(process.env.STFC_NEWS_SYNC_MS ?? 6 * 60 * 60 * 1000);
const TERRITORY_REMINDER_POLL_MS = Number(process.env.STFC_TERRITORY_REMINDER_POLL_MS ?? 60000);

function envFlag(name: string, fallback = false) {
    const value = process.env[name];
    if (value === undefined) return fallback;
    return ["1", "true", "yes", "on"].includes(value.trim().toLowerCase());
}

const startApp = async () => {
    try {
        // 1. Force the database to initialize and WAIT
        console.log("[init] Verifying database schema...");
        initDb();

        // 2. Setup API
        const app = createApi();
        app.listen(PORT, HOST, () => {
            console.log(`STFC Sync Service running at http://${HOST}:${PORT}`);
        });
        startTcpBridge();

        const repairDerived = async () => {
            let delay = 1000;
            try {
                const result = await maintenance.repair(8);
                if (result.refreshed) console.log(`[derived] refreshed=${result.refreshed}`);
                if (!result.scanned) delay = 30000;
            } catch (error) {
                console.warn("Derived catch-up deferred; parsed records remain available:", error);
                delay = 5000;
            }
            setTimeout(repairDerived, delay);
        };
        setTimeout(repairDerived, 15000);

        const runNewsSync = async () => {
            try {
                const result = await syncOfficialNews();
                console.log(`[news] official sync received=${result.received} saved=${result.saved} alliance_events=${result.alliance_events}`);
            } catch (err) {
                console.error("[news] official sync failed:", err);
            } finally {
                setTimeout(runNewsSync, NEWS_SYNC_MS);
            }
        };

        runNewsSync();

        const runTerritoryReminderPoll = async () => {
            try {
                const result = await publishDueTerritoryReminders(Number(process.env.STFC_TERRITORY_REMINDER_BATCH_SIZE ?? 20));
                if (result.checked || result.published) {
                    console.log(`[territory] reminders checked=${result.checked} published=${result.published}`);
                }
            } catch (err) {
                console.error("[territory] reminder publish failed:", err);
            } finally {
                setTimeout(runTerritoryReminderPoll, Math.max(15000, TERRITORY_REMINDER_POLL_MS));
            }
        };

        setTimeout(runTerritoryReminderPoll, Math.max(5000, Number(process.env.STFC_TERRITORY_REMINDER_START_DELAY_MS ?? 15000)));

        // 3. Start parsing catch-up in tiny batches. This keeps new battle logs useful
        // without letting parser catch-up starve the local API.
        if (envFlag("STFC_ENABLE_BACKGROUND_PARSE", true)) {
            const runPoll = async () => {
                let nextPollMs = Number(process.env.STFC_BACKGROUND_PARSE_IDLE_MS ?? IDLE_POLL_MS);
                try {
                    const result = await maintenance.parse(Number(process.env.STFC_BACKGROUND_PARSE_BATCH_SIZE ?? 1));
                    nextPollMs = result.scanned > 0 || result.hasMore
                        ? Number(process.env.STFC_BACKGROUND_PARSE_DELAY_MS ?? Math.max(POLL_MS, 2500))
                        : Number(process.env.STFC_BACKGROUND_PARSE_IDLE_MS ?? IDLE_POLL_MS);
                } catch (err) {
                    console.error("Polling error:", err);
                }
                setTimeout(runPoll, nextPollMs);
            };

            setTimeout(runPoll, Number(process.env.STFC_BACKGROUND_PARSE_START_DELAY_MS ?? 10000));
        } else {
            console.log("[parser] background parse disabled; run npm run parse:missing when you want catch-up parsing.");
        }

    } catch (err) {
        console.error("Critical Startup Error:", err);
        process.exit(1);
    }
};

startApp();
