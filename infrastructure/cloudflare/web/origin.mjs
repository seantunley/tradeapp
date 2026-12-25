// The publisher supplies a policy generated from the same headers as the asset router.
const error = (status, extra = {}) => new Response(null, {
  status, headers: { "Cache-Control": "no-store", ...extra }
});

// Stream one seek window. Discard earlier chunks, stop reading at the last requested byte.
function windowStream(body, first, last) {
  const reader = body.getReader();
  let offset = 0;
  const stream = new ReadableStream({
    async pull(controller) {
      while (true) {
        const { value, done } = await reader.read();
        if (done) throw new Error("Short video response");
        const start = offset;
        offset += value.byteLength;
        if (offset <= first) continue;
        controller.enqueue(value.subarray(Math.max(0, first - start), Math.min(offset, last + 1) - start));
        if (offset > last) {
          controller.close();
          await reader.cancel();
        }
        return;
      }
    },
    cancel(reason) { return reader.cancel(reason); }
  });
  // Workers derives Content-Length from a fixed-length body. Node tests use a standard stream.
  if (typeof FixedLengthStream === "undefined") return stream;
  const fixed = new FixedLengthStream(last - first + 1);
  void stream.pipeTo(fixed.writable).catch(() => { /* failure propagates to the reader */ });
  return fixed.readable;
}

function partial(request, response, size) {
  response.headers.set("Accept-Ranges", "bytes");
  const range = request.headers.get("Range");
  if (!range || request.method !== "GET" || response.status !== 200) return response;
  const validator = request.headers.get("If-Range");
  if (validator && validator !== response.headers.get("ETag")) return response;
  const parts = /^bytes=(\d*)-(\d*)$/i.exec(range.trim());
  if (!parts || (!parts[1] && !parts[2])) return response;
  const [,start,end] = parts;
  const first = start ? Number(start) : Math.max(0, size - Number(end));
  const last = start && end ? Math.min(size - 1, Number(end)) : size - 1;
  if (first > last || first >= size) {
    void response.body.cancel().catch(() => {});
    return error(416, { "Content-Range": "bytes */" + size });
  }
  const headers = new Headers(response.headers);
  headers.delete("Content-Encoding");
  headers.set("Content-Range", "bytes " + first + "-" + last + "/" + size);
  headers.set("Content-Length", String(last - first + 1));
  return new Response(windowStream(response.body, first, last), { status: 206, headers });
}

async function serve(request, env, url, policy) {
  if (!["GET","HEAD"].includes(request.method)) return error(405,{ Allow:"GET, HEAD" });
  const path = url.pathname;
  if (/^\/api(?:\/|$)/i.test(path)) return error(404);
  // Service bindings may call the script directly. Resolve file requests against ASSETS too.
  const file = /^\/(?:assets|_expo)\//.test(path) || /\.[^/]+$/.test(path);
  const asset = new URL(url.origin);
  // The help desk installs as its own app (#1554), so its address has its own page.
  asset.pathname = file ? path : /^\/helpdesk\/?$/.test(path) ? "/helpdesk.html" : "/index.html";
  // A navigation can revalidate the shell. Leave Range/If-Range to partial() and keep identity out.
  const headers = new Headers();
  for (const key of ["If-None-Match", "If-Modified-Since"]) {
    if (request.headers.has(key)) headers.set(key, request.headers.get(key));
  }
  const res = await env.ASSETS.fetch(new Request(asset, { method: request.method, headers }));
  const revalidated = res.status === 304 && (headers.has("If-None-Match") || headers.has("If-Modified-Since"));
  if (res.status !== 200 && !revalidated) return error(res.status === 404 ? 404 : 502);
  const out = new Response(res.body, res);
  if (["/index.html", "/helpdesk.html"].includes(asset.pathname)) {
    out.headers.set("Cache-Control","no-cache, must-revalidate");
    if (request.method === "GET" && Object.hasOwn(policy.hints || {}, path)) {
      out.headers.set("Link", policy.hints[path]);
    }
  } else if (path.startsWith("/_expo/static/")) out.headers.set("Cache-Control",policy.immutable);
  else if (Object.hasOwn(policy.cache, path)) out.headers.set("Cache-Control",policy.cache[path]);
  if (Object.hasOwn(policy.video, path)) return partial(request, out, policy.video[path]);
  return out;
}

export function createOrigin(policy) {
  return {
    async fetch(request, env) {
      const url = new URL(request.url);
      let response;
      try { response = await serve(request, env, url, policy); }
      catch { response = error(502); }
      for (const [name, value] of Object.entries(policy.headers)) response.headers.set(name, value);
      if ([200, 304].includes(response.status) && ["/why","/privacy","/support"].includes(url.pathname)) {
        response.headers.delete("X-Robots-Tag");
      }
      return response;
    }
  };
}
