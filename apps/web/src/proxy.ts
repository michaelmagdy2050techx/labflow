import { NextResponse, type NextRequest } from "next/server";

/**
 * Host-based surfaces, mirroring the API: the platform console lives only on PLATFORM_HOST,
 * where "/" is the console home. Console pages are unreachable from any other host.
 */
const PLATFORM_HOST = (process.env.PLATFORM_HOST ?? "console.localhost").toLowerCase();

export function proxy(req: NextRequest) {
  const host = (req.headers.get("host") ?? "").split(":")[0]!.toLowerCase();
  const { pathname } = req.nextUrl;
  const onConsole = host === PLATFORM_HOST;

  if (onConsole) {
    if (pathname === "/console" || pathname.startsWith("/console/")) return NextResponse.next();
    const url = req.nextUrl.clone();
    url.pathname = pathname === "/" ? "/console" : `/console${pathname}`;
    return NextResponse.rewrite(url);
  }
  if (pathname === "/console" || pathname.startsWith("/console/")) return new NextResponse("Not found", { status: 404 });
  return NextResponse.next();
}

export const config = { matcher: ["/((?!api/|_next/|favicon.ico).*)"] };
