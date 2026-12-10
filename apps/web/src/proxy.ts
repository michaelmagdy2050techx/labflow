import { NextResponse, type NextRequest } from "next/server";

/**
 * Host-based surfaces, mirroring the API:
 * - PLATFORM_HOST: the platform console ("/" is the console home).
 * - TENANT_BASE_DOMAIN and www.: the product site (landing, registration).
 * - any other host: a lab (its subdomain or custom domain). "/" is the lab dashboard; the API decides
 *   whether the host really belongs to a lab.
 * Each surface's pages are unreachable from the others.
 */
const PLATFORM_HOST = (process.env.PLATFORM_HOST ?? "console.localhost").toLowerCase();
const BASE_DOMAIN = (process.env.TENANT_BASE_DOMAIN ?? "localhost").toLowerCase();

const under = (pathname: string, prefix: string) => pathname === prefix || pathname.startsWith(`${prefix}/`);

function rewriteInto(req: NextRequest, prefix: string) {
  const { pathname } = req.nextUrl;
  if (under(pathname, prefix)) return NextResponse.next();
  const url = req.nextUrl.clone();
  url.pathname = pathname === "/" ? prefix : `${prefix}${pathname}`;
  return NextResponse.rewrite(url);
}

export function proxy(req: NextRequest) {
  const host = (req.headers.get("host") ?? "").split(":")[0]!.toLowerCase();
  const { pathname } = req.nextUrl;

  if (host === PLATFORM_HOST) return rewriteInto(req, "/console");
  const marketing = host === BASE_DOMAIN || host === `www.${BASE_DOMAIN}`;
  if (!marketing) return rewriteInto(req, "/lab");
  if (under(pathname, "/console") || under(pathname, "/lab")) return new NextResponse("Not found", { status: 404 });
  return NextResponse.next();
}

export const config = { matcher: ["/((?!api/|_next/|favicon.ico).*)"] };
