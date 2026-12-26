import type net from "node:net";

const modSockets = new Set<net.Socket>();
let activeModSocket: net.Socket | undefined;
const GAME_CHAT_MAX_LEN = Number(process.env.STFC_GAME_CHAT_MAX_LEN ?? 420);
let lastRegisteredAt: string | null = null;
let lastUnregisteredAt: string | null = null;
let lastSentAt: string | null = null;
let lastSendChannelId: string | null = null;
let lastSendSource: string | null = null;
let lastSendPreview: string | null = null;
let lastSendError: string | null = null;

export function registerModChatSocket(socket: net.Socket) {
    for (const existing of Array.from(modSockets)) {
        if (existing === socket) continue;
        modSockets.delete(existing);
        if (!existing.destroyed) {
            existing.destroy();
        }
    }

    modSockets.add(socket);
    activeModSocket = socket;
    lastRegisteredAt = new Date().toISOString();
    lastSendError = null;
    console.log(`[game-chat] mod socket registered; connected=${getGameChatSocketCount()}`);
}

export function unregisterModChatSocket(socket: net.Socket) {
    modSockets.delete(socket);
    if (activeModSocket === socket) {
        activeModSocket = undefined;
    }
    lastUnregisteredAt = new Date().toISOString();
    console.log(`[game-chat] mod socket unregistered; connected=${getGameChatSocketCount()}`);
}

export function getGameChatSocketCount() {
    for (const socket of Array.from(modSockets)) {
        if (socket.destroyed || !socket.writable) {
            modSockets.delete(socket);
            if (activeModSocket === socket) {
                activeModSocket = undefined;
            }
        }
    }

    if (activeModSocket && (activeModSocket.destroyed || !activeModSocket.writable || !modSockets.has(activeModSocket))) {
        activeModSocket = undefined;
    }

    return activeModSocket ? 1 : 0;
}

export function sendGameChatMessage(message: string, source = "local-sync", channelId?: string | null) {
    const clean = message.trim();
    if (!clean) {
        return 0;
    }

    const chunks = splitGameChatMessage(clean);
    let totalSent = 0;
    for (const chunk of chunks) {
        totalSent += sendGameChatFrame(chunk, source, channelId);
    }

    return totalSent;
}

export function sendModBridgeFrame(type: string, payload: Record<string, unknown>, source = "local-sync") {
    const frameType = type.trim();
    if (!frameType) return 0;

    const socket = activeModSocket;
    const frame = JSON.stringify({
        type: frameType,
        source,
        payload: {
            ...payload,
            source: typeof payload.source === "string" ? payload.source : source,
        },
    }) + "\n";

    if (socket && !socket.destroyed && socket.writable) {
        try {
            socket.write(frame);
            lastSentAt = new Date().toISOString();
            lastSendSource = source;
            lastSendPreview = `${frameType}: ${JSON.stringify(payload).slice(0, 140)}`;
            lastSendError = null;
            console.log(`[game-chat] queued ${frameType} frame to connected mod`);
            return 1;
        } catch (error) {
            modSockets.delete(socket);
            if (activeModSocket === socket) {
                activeModSocket = undefined;
            }
            lastSendError = error instanceof Error ? error.message : String(error);
            console.warn(`[game-chat] failed writing ${frameType} frame to mod socket:`, lastSendError);
            return 0;
        }
    }

    if (socket) {
        modSockets.delete(socket);
        activeModSocket = undefined;
    }
    lastSendError = "no connected mod socket";
    console.warn(`[game-chat] no connected mod socket; ${frameType} frame was not sent`);
    return 0;
}

export function getGameChatBridgeStatus() {
    return {
        connected_sockets: getGameChatSocketCount(),
        last_registered_at: lastRegisteredAt,
        last_unregistered_at: lastUnregisteredAt,
        last_sent_at: lastSentAt,
        last_send_channel_id: lastSendChannelId,
        last_send_source: lastSendSource,
        last_send_preview: lastSendPreview,
        last_send_error: lastSendError,
    };
}

function splitGameChatMessage(message: string) {
    const maxLen = Math.max(80, GAME_CHAT_MAX_LEN);
    const words = message.replace(/\s+/g, " ").trim().split(" ");
    const chunks: string[] = [];
    let current = "";

    for (const word of words) {
        if (!current) {
            current = word.length <= maxLen ? word : word.slice(0, maxLen);
            continue;
        }

        if (current.length + 1 + word.length <= maxLen) {
            current += ` ${word}`;
        } else {
            chunks.push(current);
            current = word.length <= maxLen ? word : word.slice(0, maxLen);
        }
    }

    if (current) chunks.push(current);
    return chunks.slice(0, 3);
}

function sendGameChatFrame(message: string, source: string, channelId?: string | null) {
    const resolvedChannelId = channelId?.trim() || process.env.STFC_GAME_CHAT_ALLIANCE_CHANNEL_ID || null;
    const frame = JSON.stringify({
        type: "game_chat_send",
        payload: {
            message,
            source,
            channel_id: resolvedChannelId || undefined,
        },
    }) + "\n";

    const socket = activeModSocket;
    let sent = 0;
    lastSendChannelId = resolvedChannelId;
    lastSendSource = source;
    lastSendPreview = message.slice(0, 160);
    if (socket && !socket.destroyed && socket.writable) {
        try {
            socket.write(frame);
            sent = 1;
            lastSentAt = new Date().toISOString();
            lastSendError = null;
        } catch (error) {
            modSockets.delete(socket);
            if (activeModSocket === socket) {
                activeModSocket = undefined;
            }
            lastSendError = error instanceof Error ? error.message : String(error);
            console.warn("[game-chat] failed writing reply frame to mod socket:", error instanceof Error ? error.message : String(error));
        }
    } else if (socket) {
        modSockets.delete(socket);
        activeModSocket = undefined;
    }

    if (sent === 0) {
        lastSendError = lastSendError ?? "no connected mod socket";
        console.warn("[game-chat] no connected mod socket; reply could not be posted into alliance chat");
    } else {
        console.log(`[game-chat] queued alliance chat reply to ${sent} mod socket(s)`);
    }

    return sent;
}
