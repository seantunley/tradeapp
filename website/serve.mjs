// Serves website/dist with the same headers as the real host: node website/serve.mjs [port]
import { createServer } from "node:http";
import { readFile } from "node:fs/promises";
import { dirname, extname, join, normalize } from "node:path";
import { fileURLToPath } from "node:url";

const dist = join(dirname(fileURLToPath(import.meta.url)), "dist");
const port = Number(process.argv[2] ?? 4173);
const types = { ".html": "text/html; charset=utf-8", ".css": "text/css", ".js": "text/javascript", ".svg": "image/svg+xml", ".webp": "image/webp", ".jpg": "image/jpeg", ".png": "image/png", ".woff2": "font/woff2", ".mp3": "audio/mpeg", ".txt": "text/plain", ".xml": "application/xml" };
const headers = Object.fromEntries((await readFile(join(dist, "_headers"), "utf8")).split(/\r?\n\r?\n/)[0].split(/\r?\n/).slice(1).map(line => line.trim().split(/: (.*)/).slice(0, 2)));
delete headers["Strict-Transport-Security"]; // this is plain http

createServer(async (request, response) => {
  let path = decodeURIComponent(new URL(request.url, "http://x").pathname);
  if (path.endsWith("/")) path += "index.html";
  const file = normalize(join(dist, path));
  const found = file.startsWith(dist) && await readFile(file).catch(() => null);
  response.writeHead(found ? 200 : 404, { ...headers, "Content-Type": found ? types[extname(file)] ?? "application/octet-stream" : types[".html"] });
  response.end(found || await readFile(join(dist, "404.html")));
}).listen(port, "127.0.0.1", () => console.log(`http://127.0.0.1:${port}`));
