import { request as httpRequest } from "node:http";
import { request as httpsRequest } from "node:https";
import { Readable } from "node:stream";
import { serverEnv } from "@/lib/server-env";

/**
 * Same-origin pass-through to the API. The browser's Host header is forwarded unchanged because the API
 * decides the surface and the tenant from it (never from anything the client sends in the body).
 * In production a reverse proxy may route /api straight to the API instead; behaviour is identical.
 */
export const dynamic = "force-dynamic";

const HOP = new Set(["connection", "keep-alive", "transfer-encoding", "upgrade", "proxy-connection", "te", "trailer", "content-length"]);

async function forward(req: Request): Promise<Response> {
  const incoming = new URL(req.url);
  const target = new URL(incoming.pathname + incoming.search, serverEnv.apiOrigin);
  const headers: Record<string, string> = {};
  req.headers.forEach((v, k) => {
    if (!HOP.has(k)) headers[k] = v;
  });
  // The API only trusts forwarded headers when TRUST_PROXY is set; this proxy is that one hop.
  headers["x-forwarded-proto"] = incoming.protocol.replace(":", "");
  const body = req.method === "GET" || req.method === "HEAD" ? undefined : Buffer.from(await req.arrayBuffer());
  if (body) headers["content-length"] = String(body.length);

  const send = target.protocol === "https:" ? httpsRequest : httpRequest;
  return new Promise<Response>((resolve) => {
    const out = send(target, { method: req.method, headers }, (res) => {
      const h = new Headers();
      for (const [k, v] of Object.entries(res.headers)) {
        if (v === undefined || HOP.has(k)) continue;
        for (const one of Array.isArray(v) ? v : [v]) h.append(k, one);
      }
      const stream = res.statusCode === 204 || res.statusCode === 304 ? null : (Readable.toWeb(res) as ReadableStream);
      resolve(new Response(stream, { status: res.statusCode ?? 502, headers: h }));
    });
    out.on("error", () =>
      resolve(Response.json({ error: { code: "API_UNREACHABLE", message: "السيرفر مش متاح دلوقتي. جرب كمان شوية." } }, { status: 502 })),
    );
    if (body) out.write(body);
    out.end();
  });
}

export { forward as GET, forward as POST, forward as PUT, forward as PATCH, forward as DELETE };
