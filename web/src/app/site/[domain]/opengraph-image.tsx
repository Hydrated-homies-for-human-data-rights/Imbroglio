import { cacheLife } from "next/cache"
import { ImageResponse } from "next/og"
import { getSite, type Site } from "@/lib/api"
import { cleanDomain } from "@/lib/format"
import { FAINT, INK, MONO, MUTED, OG_SIZE, OgFrame, OgLabel, TIER_COLOR, TIER_WORD, TierShape, clip, ogFonts } from "@/lib/og"

// The link preview for a report: what a chat app shows when someone shares
// imbroglio.io/site/<domain>. The site, its rating and score, and the biggest
// things that took points off. Same data as the report page.

export const alt = "The site's Imbroglio privacy rating"
export const size = OG_SIZE
export const contentType = "image/png"

// A preview is fetched by every chat app a link is pasted into, so the data
// behind it is cached for a few minutes per site instead of read on every
// hit, and the image itself may be kept by the CDN as long. A failed read
// throws, so it isn't cached; the image then says "not rated yet" once.
async function siteFor(domain: string): Promise<Site> {
  "use cache"
  cacheLife({ stale: 300, revalidate: 900, expire: 86_400 })
  return getSite(domain)
}
const CACHE_CONTROL = "public, max-age=300, s-maxage=900, stale-while-revalidate=86400"

export default async function Image({ params }: { params: Promise<{ domain: string }> }) {
  // Only ever a cleaned domain on the image: arbitrary text from the link
  // would otherwise be drawn as if we said it.
  let domain: string | null = null
  try {
    domain = cleanDomain(decodeURIComponent((await params).domain))
  } catch {}
  if (!domain) return new Response(null, { status: 404 })
  const site: Site | null = await siteFor(domain).catch(() => null)
  const card = site?.scorecard ?? null

  const domainSize = domain.length > 24 ? 52 : 72
  const head = (
    <div style={{ display: "flex", flexDirection: "column" }}>
      <OgLabel>PRIVACY REPORT</OgLabel>
      <div style={{ display: "flex", marginTop: 6, fontSize: domainSize, fontWeight: 600, letterSpacing: -2.5, lineHeight: 1.05, wordBreak: "break-all", color: INK }}>
        {domain}
      </div>
    </div>
  )

  // The report's verdict block: between ink rules, the rating and score,
  // then the two biggest deductions, each kept to two lines.
  const body = card ? (
    <div style={{ display: "flex", flexDirection: "column" }}>
      {head}
      <div style={{ display: "flex", alignItems: "center", marginTop: 20, paddingTop: 16, borderTop: `2px solid ${INK}`, color: TIER_COLOR[card.headline] }}>
        <TierShape tier={card.headline} size={46} />
        <div style={{ display: "flex", marginLeft: 18, fontSize: 56, fontWeight: 600, letterSpacing: -1.5 }}>
          {TIER_WORD[card.headline]}
        </div>
        {card.score && (
          <div style={{ display: "flex", alignItems: "center", marginLeft: 20 }}>
            <span style={{ fontSize: 48, fontWeight: 600, color: FAINT }}>·</span>
            <div style={{ display: "flex", alignItems: "baseline", marginLeft: 20 }}>
              <span style={{ fontSize: 72, fontWeight: 600, letterSpacing: -2.5 }}>{card.score.value}</span>
              <span style={{ marginLeft: 4, fontSize: 34, fontWeight: 600, opacity: 0.75 }}>/100</span>
            </div>
          </div>
        )}
      </div>
      <div style={{ display: "flex", flexDirection: "column", marginTop: 14, fontSize: 26, fontWeight: 500, lineHeight: 1.3, color: INK }}>
        {card.score && card.score.deductions.length > 0
          ? card.score.deductions.slice(0, 2).map((d) => (
              <div key={d.check_id} style={{ display: "flex", marginTop: 8 }}>
                <span style={{ width: 80, flexShrink: 0, fontFamily: MONO, fontWeight: 500, color: TIER_COLOR.EXTENSIVE }}>−{d.points}</span>
                <span style={{ flex: 1 }}>{clip(d.plain ?? d.meaning)}</span>
              </div>
            ))
          : (
              <div style={{ display: "flex", color: MUTED }}>
                {card.headline === "UNCLEAR"
                  ? "Too few of the key questions were answered to give a score."
                  : card.headline === "LIMITED"
                    ? "No red flags in its privacy policy or terms."
                    : "Rated from its own privacy policy and terms."}
              </div>
            )}
      </div>
    </div>
  ) : (
    <div style={{ display: "flex", flexDirection: "column" }}>
      {head}
      <div style={{ display: "flex", marginTop: 26, paddingTop: 20, borderTop: `2px solid ${INK}`, fontSize: 34, fontWeight: 500, color: MUTED }}>
        Not rated yet. Ask for it on imbroglio.io.
      </div>
    </div>
  )

  return new ImageResponse(
    <OgFrame footer="Every rating quotes the site’s own policy, checked word for word · imbroglio.io">{body}</OgFrame>,
    { ...size, fonts: await ogFonts(), headers: { "Cache-Control": CACHE_CONTROL } },
  )
}
