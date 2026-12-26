import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import { fileURLToPath } from "node:url";

const rootDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const distDir = path.join(rootDir, "dist");
const indexFile = path.join(distDir, "index.html");
const host = process.env.STFC_WEB_HOST || "0.0.0.0";
const port = Number(process.env.STFC_WEB_PORT || 8080);

const mimeTypes = new Map([
  [".css", "text/css; charset=utf-8"],
  [".gif", "image/gif"],
  [".html", "text/html; charset=utf-8"],
  [".ico", "image/x-icon"],
  [".glb", "model/gltf-binary"],
  [".jpg", "image/jpeg"],
  [".jpeg", "image/jpeg"],
  [".js", "text/javascript; charset=utf-8"],
  [".json", "application/json; charset=utf-8"],
  [".map", "application/json; charset=utf-8"],
  [".png", "image/png"],
  [".svg", "image/svg+xml"],
  [".txt", "text/plain; charset=utf-8"],
  [".webp", "image/webp"],
]);

function sendText(res, statusCode, text) {
  res.writeHead(statusCode, { "Content-Type": "text/plain; charset=utf-8" });
  res.end(text);
}

function resolveDistPath(pathname) {
  let decoded;
  try {
    decoded = decodeURIComponent(pathname);
  } catch {
    return null;
  }

  const normalized = path.normalize(decoded).replace(/^([/\\])+/, "");
  const filePath = path.resolve(distDir, normalized || "index.html");
  if (filePath !== distDir && !filePath.startsWith(`${distDir}${path.sep}`)) {
    return null;
  }
  return filePath;
}

function serveFile(req, res, filePath, statusCode = 200) {
  const ext = path.extname(filePath).toLowerCase();
  const contentType = mimeTypes.get(ext) || "application/octet-stream";
  const headers = {
    "Content-Type": contentType,
    "Cache-Control": ext === ".html" ? "no-store" : "public, max-age=60",
  };

  res.writeHead(statusCode, headers);
  if (req.method === "HEAD") {
    res.end();
    return;
  }
  fs.createReadStream(filePath).pipe(res);
}

const server = http.createServer((req, res) => {
  if (req.method !== "GET" && req.method !== "HEAD") {
    sendText(res, 405, "Method not allowed");
    return;
  }

  const requestUrl = new URL(req.url || "/", `http://${req.headers.host || "localhost"}`);
  const pathname = requestUrl.pathname === "/" ? "/index.html" : requestUrl.pathname;
  const requestedFile = resolveDistPath(pathname);

  if (!requestedFile) {
    sendText(res, 400, "Bad request");
    return;
  }

  if (fs.existsSync(requestedFile) && fs.statSync(requestedFile).isFile()) {
    serveFile(req, res, requestedFile);
    return;
  }

  if (path.extname(pathname)) {
    sendText(res, 404, "Not found");
    return;
  }

  if (!fs.existsSync(indexFile)) {
    sendText(res, 500, "dist/index.html is missing. Run npm run build first.");
    return;
  }

  serveFile(req, res, indexFile);
});

server.listen(port, host, () => {
  console.log(`[web] STFC toolbox serving ${distDir} at http://${host}:${port}`);
});

