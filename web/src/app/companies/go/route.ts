import { NextResponse, type NextRequest } from "next/server"
import { cleanDomain } from "@/lib/format"

// The For companies lookup form posts here (GET, so it works without
// script): a cleaned domain goes to its page for site owners, anything else
// back to the form. Only paths on this site are ever redirected to.
export function GET(req: NextRequest) {
  const raw = (req.nextUrl.searchParams.get("site") ?? "").slice(0, 300)
  const domain = cleanDomain(raw)
  const to = domain ? `/site/${encodeURIComponent(domain)}/improve` : "/companies?bad=1"
  return NextResponse.redirect(new URL(to, req.nextUrl.origin), 303)
}
