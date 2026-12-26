import http from "node:http";
import { URL } from "node:url";

const listenHost = process.env.STFC_COMPAT_LISTEN_HOST ?? "127.0.0.1";
const listenPort = Number(process.env.STFC_COMPAT_LISTEN_PORT ?? 8082);
const targetBase = process.env.STFC_COMPAT_TARGET ?? "http://127.0.0.1:8787";

const server = http.createServer((clientReq, clientRes) => {
    const targetUrl = new URL(clientReq.url ?? "/", targetBase);
    const headers = { ...clientReq.headers };
    headers.host = targetUrl.host;

    const proxyReq = http.request(
        targetUrl,
        {
            method: clientReq.method,
            headers,
        },
        (proxyRes) => {
            clientRes.writeHead(proxyRes.statusCode ?? 502, proxyRes.headers);
            proxyRes.pipe(clientRes);
        },
    );

    proxyReq.on("error", (error) => {
        clientRes.writeHead(502, { "content-type": "application/json" });
        clientRes.end(JSON.stringify({ error: error.message }));
    });

    clientReq.pipe(proxyReq);
});

server.listen(listenPort, listenHost, () => {
    console.log(`[compat] forwarding http://${listenHost}:${listenPort} -> ${targetBase}`);
});
