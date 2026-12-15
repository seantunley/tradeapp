// Development-only static origin. The public gateway owns /api, sessions and rate limits.
const noStore = { "Cache-Control": "no-store" };
const unavailable = () => new Response(null, { status: 404, headers: noStore });

function partial(request, response) {
  const range = request.headers.get("Range");
  if (!range || request.method !== "GET" || response.status !== 200) return response;
  const validator = request.headers.get("If-Range");
  if (validator && validator !== response.headers.get("ETag")) return response;
  const parts = /^bytes=(\d*)-(\d*)$/i.exec(range.trim());
  if (!parts || (!parts[1] && !parts[2])) return response;
  return sliceVideo(response, parts);
}

async function sliceVideo(response, [, start, end]) {
  // Only the public introduction video. Workers Assets does not natively serve byte ranges.
  const bytes = await response.arrayBuffer();
  const size = bytes.byteLength;
  const first = start ? Number(start) : Math.max(0, size - Number(end));
  const last = start && end ? Math.min(size - 1, Number(end)) : size - 1;
  if (first > last || first >= size) {
    return new Response(null, { status: 416, headers: { ...noStore, "Content-Range": "bytes */" + size } });
  }
  const headers = new Headers(response.headers);
  headers.delete("Content-Encoding");
  headers.set("Accept-Ranges", "bytes");
  headers.set("Content-Range", "bytes " + first + "-" + last + "/" + size);
  headers.set("Content-Length", String(last - first + 1));
  return new Response(bytes.slice(first, last + 1), { status: 206, headers });
}

export default {
  async fetch(request, env) {
    if (!["GET", "HEAD"].includes(request.method)) {
      return new Response(null, { status: 405, headers: { ...noStore, Allow: "GET, HEAD" } });
    }
    const url = new URL(request.url);
    const path = url.pathname;
    if (/^\/api(?:\/|$)/i.test(path)) return unavailable();
    const video = /^\/media\/[a-z0-9-]+\.[0-9a-f]{8}\.mp4$/.test(path);
    if (!video && path !== "/index.html" && (/^\/(?:assets|_expo)\//.test(path) || /\.[^/]+$/.test(path))) {
      return unavailable();
    }
    // No cookies, auth headers or URL parameters to the static store.
    const asset = new URL(video ? path : "/index.html", url.origin);
    const res = await env.ASSETS.fetch(new Request(asset, { method: request.method }));
    if (!res.ok) return unavailable();
    const out = new Response(res.body, res);
    if (video) {
      out.headers.set("Accept-Ranges", "bytes");
      return partial(request, out);
    }
    out.headers.set("Cache-Control", "no-cache, must-revalidate");
    if (["/why", "/privacy", "/support"].includes(path)) out.headers.delete("X-Robots-Tag");
    return out;
  },
};
