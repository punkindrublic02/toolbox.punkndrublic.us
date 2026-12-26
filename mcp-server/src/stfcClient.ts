export type RecentBattle = {
    id: number;
    battle_id: number | null;
    battle_time: string | null;
    initiator_id: string | null;
    target_id: string | null;
    initiator_wins: number;
    parsed_at?: string | null;
    parse_error?: string | null;
};

export type ParsedBattleRow = {
    id?: number;
    pk_id?: number;
    battle_id?: string | number | null;
    battle_time?: string | null;
    initiator_id?: string | null;
    target_id?: string | null;
    initiator_wins?: boolean | number | null;
    parsed_json?: any;
    analysis_json?: any;
    summary_text?: string | null;
};

export class StfcApiClient {
    private readonly baseUrl: string;

    constructor(baseUrl?: string) {
        // Enforce trailing slash to protect native URL resolution mechanics
        const base =
            baseUrl ??
            process.env.STFC_API_BASE_URL ??
            process.env.STFC_LOCAL_SYNC_URL_DEV ??
            process.env.STFC_API_BASE ??
            "http://127.0.0.1:8787";
        this.baseUrl = base.endsWith("/") ? base : `${base}/`;
    }

    /**
     * Core request helper that safely handles URL resolution and explicit JSON routing.
     */
    private async request<T>(path: string, options?: RequestInit): Promise<T> {
        // Remove leading slash if present, since baseUrl now guaranteed to end with one
        const cleanPath = path.startsWith("/") ? path.slice(1) : path;
        const url = new URL(cleanPath, this.baseUrl).toString();

        const headers = new Headers(options?.headers);
        if (!headers.has("Accept")) {
            headers.set("Accept", "application/json");
        }

        const res = await fetch(url, { ...options, headers });

        if (!res.ok) {
            const text = await res.text().catch(() => "");
            throw new Error(`API Error [${res.status} ${res.statusText}] at ${url}: ${text}`.trim());
        }

        return (await res.json()) as T;
    }

    // ==========================================
    // System & Maintenance Endpoints
    // ==========================================

    async health() {
        return this.request<{ ok: boolean }>("health");
    }

    async triggerParseBatch(limit = 0): Promise<unknown> {
        return this.request<unknown>("parse-batch", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ limit })
        });
    }

    // ==========================================
    // Battle Log Query Endpoints
    // ==========================================

    async listRecentBattles(limit = 300): Promise<RecentBattle[]> {
        // Updated query composition using standard URLSearchParams pattern
        const params = new URLSearchParams({ limit: String(limit) });
        // NOTE: Switch path string to "events" if comment alignment was correct
        return this.request<RecentBattle[]>(`battles?${params.toString()}`);
    }

    async getBattleRow(eventId: number): Promise<ParsedBattleRow> {
        return this.request<ParsedBattleRow>(`battles/${encodeURIComponent(eventId)}`);
    }

    async getBattleOfficers(eventId: number): Promise<any[]> {
        return this.request<any[]>(`battles/${encodeURIComponent(eventId)}/officers`);
    }

    async getBattleByBattleId(battleId: string | number): Promise<any> {
        return this.request<any>(`battles/by-battle-id/${encodeURIComponent(battleId)}`);
    }

    async getBattleSummaryByBattleId(battleId: string | number): Promise<any> {
        return this.request<any>(`battles/by-battle-id/${encodeURIComponent(battleId)}/summary`);
    }

    // ==========================================
    // Analytics & Legacy Endpoints
    // ==========================================

    async getBattleJson(pkId: number): Promise<unknown> {
        return this.request<unknown>(`battle/${encodeURIComponent(pkId)}/json`);
    }

    async renderBattle(pkId: number): Promise<unknown> {
        return this.request<unknown>(`battle/${encodeURIComponent(pkId)}/render`);
    }

    async getBattleAnalysis(pkId: number): Promise<unknown> {
        return this.request<unknown>(`battle/${encodeURIComponent(pkId)}/analysis`);
    }

    async renderBattleAnalysis(pkId: number): Promise<unknown> {
        return this.request<unknown>(`battle/${encodeURIComponent(pkId)}/analysis/render`);
    }

    async comparePlayerShipToOthers(playerName: string, shipName: string, allianceTag?: string, limit = 200) {
        const params = new URLSearchParams({
            player_name: playerName,
            ship_name: shipName,
            limit: String(limit),
        });
        if (allianceTag) params.set("alliance_tag", allianceTag);

        return this.request<unknown>(`compare/player-ship?${params.toString()}`);
    }

    async summarizeShipPatterns(shipName: string, allianceTag?: string, limit = 200) {
        const params = new URLSearchParams({
            ship_name: shipName,
            limit: String(limit),
        });
        if (allianceTag) params.set("alliance_tag", allianceTag);

        return this.request<unknown>(`patterns/ship?${params.toString()}`);
    }
}
