import net from "node:net";
import { StringDecoder } from "node:string_decoder";
import { ingestPayload, localTcpBridgeApiClient } from "./api";
import { registerModChatSocket, sendGameChatMessage, unregisterModChatSocket } from "./gameChatBridge";

type TcpBridgeOptions = {
    host?: string;
    port?: number;
};

export function startTcpBridge(options: TcpBridgeOptions = {}) {
    const host = options.host ?? process.env.STFC_TCP_BRIDGE_HOST ?? "127.0.0.1";
    const port = options.port ?? Number(process.env.STFC_TCP_BRIDGE_PORT ?? process.env.STFC_TCP_PORT ?? 8094);
    const bridgeClient = localTcpBridgeApiClient();

    const server = net.createServer((socket) => {
        console.log(`[tcp-bridge] mod client connected from ${socket.remoteAddress ?? "unknown"}`);
        registerModChatSocket(socket);

        // Use StringDecoder to safely handle multi-byte UTF-8 split across chunks
        const decoder = new StringDecoder("utf8");
        let buffer = "";

        socket.on("data", (chunk) => {
            // Safe decoding across network packets
            buffer += decoder.write(chunk);

            let newlineIndex: number;
            // Process all complete lines in the buffer
            while ((newlineIndex = buffer.indexOf("\n")) !== -1) {
                const line = buffer.slice(0, newlineIndex).trim();
                buffer = buffer.slice(newlineIndex + 1);

                if (!line) continue;

                // Simple check: if a line contains null bytes, it's corrupt/binary
                if (line.includes("\0")) {
                    console.warn("[tcp-bridge] ignored binary or corrupt frame from mod bridge");
                    continue;
                }

                let payload: unknown;
                try {
                    payload = JSON.parse(line);
                } catch (err) {
                    console.warn("[tcp-bridge] invalid JSON frame:", err instanceof Error ? err.message : String(err));
                    continue;
                }

                void ingestPayload(payload, bridgeClient)
                    .then((result: any) => {
                        if (result?.ok === false) {
                            console.warn(`[tcp-bridge] ingest rejected: ${result.reason ?? result.error ?? "unknown"}`);
                        }

                        const replies = Array.isArray(result?.game_chat_replies) ? result.game_chat_replies : [];
                        for (const reply of replies) {
                            const message = String(reply ?? "").trim();
                            if (!message) continue;

                            const sent = sendGameChatMessage(message, "local-sync", result?.channel_id ?? result?.channelId);
                            if (sent === 0) {
                                console.warn("[tcp-bridge] game chat reply produced, but no mod socket was connected");
                            }
                        }
                    })
                    .catch((err) => {
                        console.error("[tcp-bridge] ingest failed:", err instanceof Error ? err.message : String(err));
                    });
            }
        });

        socket.on("error", (err) => {
            console.warn("[tcp-bridge] socket error:", err.message);
        });

        socket.on("close", () => {
            unregisterModChatSocket(socket);
            // Flush any remaining characters in decoder internal state
            const remaining = decoder.end().trim();
            if (remaining) {
                try {
                    void ingestPayload(JSON.parse(remaining), bridgeClient).catch(() => { });
                } catch {
                    // Ignore trailing garbage on disconnect
                }
            }
            console.log("[tcp-bridge] mod client disconnected");
        });
    });

    server.on("error", (err: NodeJS.ErrnoException) => {
        if (err.code === "EADDRINUSE") {
            console.warn(`[tcp-bridge] ${host}:${port} already in use; bridge listener not started`);
            return;
        }
        console.error("[tcp-bridge] listener failed:", err.message);
    });

    server.listen(port, host, () => {
        console.log(`[tcp-bridge] listening at tcp://${host}:${port}`);
    });

    return server;
}
