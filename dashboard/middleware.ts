import { NextRequest, NextResponse } from "next/server";

// HTTP Basic auth for the whole app. Set DASH_PASSWORD (and optionally DASH_USER) to enable it.
// With no password set, the app stays open (LAN-only use).
// DASH_PUBLIC=1 opens the read-only dashboard (GET/HEAD) to everyone; the app has no write routes.
const PUBLIC = process.env.DASH_PUBLIC === "1";
const USER = process.env.DASH_USER || "admin";
const PASSWORD = process.env.DASH_PASSWORD || "";

function safeEqual(a: string, b: string) {
  let diff = a.length ^ b.length;
  for (let i = 0; i < Math.max(a.length, b.length); i++) {
    diff |= (a.charCodeAt(i) || 0) ^ (b.charCodeAt(i) || 0);
  }
  return diff === 0;
}

export function middleware(req: NextRequest) {
  if (!PASSWORD) return NextResponse.next();
  if (PUBLIC && (req.method === "GET" || req.method === "HEAD")) return NextResponse.next();
  const header = req.headers.get("authorization") || "";
  if (header.startsWith("Basic ")) {
    try {
      const decoded = atob(header.slice(6));
      const i = decoded.indexOf(":");
      if (i >= 0 && safeEqual(decoded.slice(0, i), USER) && safeEqual(decoded.slice(i + 1), PASSWORD)) {
        return NextResponse.next();
      }
    } catch {}
  }
  return new NextResponse("Authentication required", {
    status: 401,
    headers: { "WWW-Authenticate": 'Basic realm="Runner Monitor", charset="UTF-8"' },
  });
}

export const config = { matcher: "/:path*" };
