import { createHash } from "node:crypto";
import { db } from "./db";

export type NormalizedNewsItem = {
    news_id?: string;
    source?: string;
    event_type?: string;
    category?: string | null;
    title: string;
    summary?: string | null;
    body_text?: string | null;
    url?: string | null;
    image_url?: string | null;
    starts_at?: string | null;
    ends_at?: string | null;
    published_at?: string | null;
    updated_at?: string | null;
    raw_json?: unknown;
};

type SaveNewsResult = {
    received: number;
    saved: number;
    alliance_events: number;
    ids: string[];
};

function stripHtml(value: unknown) {
    return String(value ?? "")
        .replace(/<script[\s\S]*?<\/script>/gi, " ")
        .replace(/<style[\s\S]*?<\/style>/gi, " ")
        .replace(/<[^>]+>/g, " ")
        .replace(/&nbsp;/gi, " ")
        .replace(/&amp;/gi, "&")
        .replace(/&#8217;/g, "'")
        .replace(/&#8216;/g, "'")
        .replace(/&#8220;/g, '"')
        .replace(/&#8221;/g, '"')
        .replace(/&#038;/g, "&")
        .replace(/\s+/g, " ")
        .trim();
}

function textValue(...values: unknown[]) {
    for (const value of values) {
        if (value === undefined || value === null) continue;
        const text = stripHtml(typeof value === "object" && "rendered" in (value as any) ? (value as any).rendered : value);
        if (text) return text;
    }
    return null;
}

function urlValue(...values: unknown[]) {
    for (const value of values) {
        if (typeof value === "string" && /^https?:\/\//i.test(value.trim())) return value.trim();
        if (value && typeof value === "object") {
            const nested = urlValue(
                (value as any).url,
                (value as any).src,
                (value as any).source_url,
                (value as any).href,
            );
            if (nested) return nested;
        }
    }
    return null;
}

function isoDate(value: unknown) {
    if (value === undefined || value === null || value === "") return null;
    if (typeof value === "number") {
        const ms = value > 10_000_000_000 ? value : value * 1000;
        const date = new Date(ms);
        return Number.isNaN(date.getTime()) ? null : date.toISOString();
    }
    const date = new Date(String(value));
    return Number.isNaN(date.getTime()) ? null : date.toISOString();
}

function stableId(item: NormalizedNewsItem) {
    const input = [
        item.source ?? "unknown",
        item.url ?? "",
        item.title,
        item.published_at ?? "",
        item.starts_at ?? "",
    ].join("|");

    return createHash("sha256").update(input).digest("hex").slice(0, 32);
}

function eventTypeFor(item: NormalizedNewsItem) {
    const source = String(item.source ?? "").toLowerCase();
    const category = String(item.category ?? "").toLowerCase();
    const title = String(item.title ?? "").toLowerCase();

    if (source.includes("official_stfc_news")) return "news";
    if (item.starts_at || item.ends_at) return "game_event";
    if (source.includes("game_news") || source.includes("event")) return "game_event";
    if (/event|arc|battle pass|leaderboard|tournament|treasury|calendar/.test(category)) return "game_event";
    if (/event|battle pass|leaderboard|tournament|calendar/.test(title)) return "game_event";
    return "news";
}

function nestedArray(value: any) {
    if (!value || typeof value !== "object") return null;
    for (const key of ["news", "items", "articles", "events", "data", "game_news", "gameNews", "payload", "results"]) {
        if (Array.isArray(value[key])) return value[key];
        if (value[key] && typeof value[key] === "object") {
            const found = nestedArray(value[key]);
            if (found) return found;
        }
    }
    return null;
}

function imageFromEmbedded(item: any) {
    const media = item?._embedded?.["wp:featuredmedia"];
    if (Array.isArray(media)) return urlValue(media[0]?.source_url, media[0]?.media_details?.sizes?.large?.source_url);
    return null;
}

function normalizeOne(raw: any, source: string): NormalizedNewsItem | null {
    if (!raw || typeof raw !== "object") return null;

    const title = textValue(raw.title, raw.headline, raw.name, raw.subject);
    if (!title) return null;

    const summary = textValue(raw.summary, raw.description, raw.subtitle, raw.excerpt, raw.short_description);
    const body = textValue(raw.body_text, raw.body, raw.content, raw.text, raw.message);
    const url = urlValue(raw.url, raw.link, raw.permalink, raw.deep_link, raw.deeplink);
    const image = urlValue(raw.image_url, raw.image, raw.banner, raw.thumbnail, raw.icon) ?? imageFromEmbedded(raw);
    const explicitId = textValue(raw.news_id, raw.id, raw.article_id, raw.guid?.rendered, raw.guid, raw.slug);

    const item: NormalizedNewsItem = {
        news_id: explicitId ? `${source}:${explicitId}` : undefined,
        source,
        category: textValue(raw.category, raw.type, raw.news_type, raw.event_type),
        title,
        summary,
        body_text: body,
        url,
        image_url: image,
        starts_at: isoDate(raw.starts_at ?? raw.start_at ?? raw.start_time ?? raw.startDate ?? raw.start_date),
        ends_at: isoDate(raw.ends_at ?? raw.end_at ?? raw.end_time ?? raw.endDate ?? raw.end_date),
        published_at: isoDate(raw.published_at ?? raw.publish_at ?? raw.date_gmt ?? raw.date ?? raw.created_at ?? raw.created),
        updated_at: isoDate(raw.updated_at ?? raw.modified_gmt ?? raw.modified ?? raw.updated),
        raw_json: raw,
    };

    item.event_type = eventTypeFor(item);
    item.news_id = item.news_id ?? stableId(item);
    return item;
}

export function normalizeNewsPayload(payload: unknown, source = "game_news_sync") {
    if (Array.isArray(payload)) {
        return payload.map((entry) => normalizeOne(entry, source)).filter(Boolean) as NormalizedNewsItem[];
    }

    const root = payload as any;
    const payloadSource = textValue(root?.source, root?.type) ?? source;
    const array = nestedArray(root);
    if (array) return array.map((entry) => normalizeOne(entry, payloadSource)).filter(Boolean) as NormalizedNewsItem[];

    const one = normalizeOne(root, payloadSource);
    return one ? [one] : [];
}

export function saveNewsItems(items: NormalizedNewsItem[]): SaveNewsResult {
    const upsertNews = db.prepare(`
        INSERT INTO stfc_game_news (
            news_id, source, category, title, summary, body_text, url, image_url,
            starts_at, ends_at, published_at, updated_at, raw_json
        )
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(news_id) DO UPDATE SET
            source = excluded.source,
            category = excluded.category,
            title = excluded.title,
            summary = excluded.summary,
            body_text = excluded.body_text,
            url = excluded.url,
            image_url = excluded.image_url,
            starts_at = excluded.starts_at,
            ends_at = excluded.ends_at,
            published_at = excluded.published_at,
            updated_at = COALESCE(excluded.updated_at, CURRENT_TIMESTAMP),
            raw_json = excluded.raw_json
    `);

    const upsertEvent = db.prepare(`
        INSERT INTO stfc_alliance_events (
            event_id, source_news_id, source, event_type, title, description,
            starts_at, ends_at, published_at, url, raw_json, updated_at
        )
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, CURRENT_TIMESTAMP)
        ON CONFLICT(event_id) DO UPDATE SET
            source = excluded.source,
            title = excluded.title,
            description = excluded.description,
            starts_at = excluded.starts_at,
            ends_at = excluded.ends_at,
            published_at = excluded.published_at,
            url = excluded.url,
            raw_json = excluded.raw_json,
            updated_at = CURRENT_TIMESTAMP
    `);

    const ids: string[] = [];
    let allianceEvents = 0;
    const transaction = db.transaction(() => {
        for (const input of items) {
            const item = { ...input, news_id: input.news_id ?? stableId(input), source: input.source ?? "unknown" };
            upsertNews.run(
                item.news_id,
                item.source,
                item.category ?? null,
                item.title,
                item.summary ?? null,
                item.body_text ?? null,
                item.url ?? null,
                item.image_url ?? null,
                item.starts_at ?? null,
                item.ends_at ?? null,
                item.published_at ?? null,
                item.updated_at ?? null,
                JSON.stringify(item.raw_json ?? item),
            );
            const eventType = item.event_type ?? eventTypeFor(item);
            if (eventType !== "news" && (item.starts_at || item.ends_at)) {
                upsertEvent.run(
                    `event:${item.news_id}`,
                    item.news_id,
                    item.source,
                    eventType,
                    item.title,
                    item.summary ?? item.body_text ?? null,
                    item.starts_at ?? null,
                    item.ends_at ?? null,
                    item.published_at ?? null,
                    item.url ?? null,
                    JSON.stringify(item.raw_json ?? item),
                );
                allianceEvents += 1;
            }
            ids.push(item.news_id);
        }
    });

    transaction();
    return { received: items.length, saved: ids.length, alliance_events: allianceEvents, ids };
}

function discordWebhookUrl() {
    return (
        process.env.STFC_NEWS_DISCORD_WEBHOOK_URL?.trim() ||
        process.env.STFC_DISCORD_WEBHOOK_URL?.trim() ||
        ""
    );
}

function clip(value: string | null | undefined, max = 1800) {
    const text = stripHtml(value ?? "");
    return text.length > max ? `${text.slice(0, max - 3)}...` : text;
}

export async function publishNewsToDiscord(limit = 5) {
    const webhookUrl = discordWebhookUrl();
    if (!webhookUrl) return { ok: false, error: "Discord webhook URL is not configured", published: 0 };

    const rows = db.prepare(`
        SELECT news_id, title, summary, body_text, url, image_url, published_at
        FROM stfc_game_news
        WHERE posted_discord_at IS NULL
        ORDER BY COALESCE(published_at, created_at) DESC
        LIMIT ?
    `).all(Math.max(1, Math.min(limit, 20))) as any[];

    let published = 0;
    for (const row of rows) {
        const embed: any = {
            title: clip(row.title, 256),
            description: clip(row.summary ?? row.body_text, 1800),
            url: row.url ?? undefined,
            timestamp: row.published_at ? new Date(row.published_at).toISOString() : undefined,
            footer: { text: "STFC News" },
        };
        if (row.image_url) embed.image = { url: row.image_url };

        const response = await fetch(webhookUrl, {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({ embeds: [embed] }),
        });

        if (!response.ok) {
            const body = await response.text().catch(() => "");
            throw new Error(`Discord webhook failed: ${response.status} ${body}`);
        }

        db.prepare(`UPDATE stfc_game_news SET posted_discord_at = CURRENT_TIMESTAMP WHERE news_id = ?`).run(row.news_id);
        published += 1;
    }

    return { ok: true, published };
}

export async function syncOfficialNews() {
    const url =
        process.env.STFC_OFFICIAL_NEWS_URL?.trim() ||
        "https://startrekfleetcommand.com/wp-json/wp/v2/posts?per_page=20&_embed=1";
    const response = await fetch(url, { headers: { accept: "application/json" } });
    if (!response.ok) throw new Error(`Official news fetch failed: ${response.status}`);

    const payload = await response.json();
    const items = normalizeNewsPayload(payload, "official_stfc_news");
    return saveNewsItems(items);
}
