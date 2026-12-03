import { ImageResponse } from "next/og"
import { INK, MUTED, OG_SIZE, OgFrame, PAPER, PINK, TierShape, ogFonts } from "@/lib/og"

// The default link preview, for the home page and any page without its own:
// the front page's title and subtitle, and four ratings as knots on the
// thread.

export const alt = "Imbroglio: nobody reads privacy policies. Know what you agreed to."
export const size = OG_SIZE
export const contentType = "image/png"

export default async function Image() {
  return new ImageResponse(
    <OgFrame footer="Privacy policies and terms, rated with the exact quotes behind every rating · imbroglio.io">
      <div style={{ display: "flex", maxWidth: 900, fontSize: 88, fontWeight: 600, letterSpacing: -3, lineHeight: 1, color: INK }}>
        Nobody reads privacy policies.
      </div>
      <div style={{ display: "flex", marginTop: 20, fontSize: 40, fontWeight: 600, letterSpacing: -0.6, color: INK }}>
        Know what you agreed to.
      </div>
      <div style={{ display: "flex", marginTop: 12, fontSize: 28, fontWeight: 500, color: MUTED }}>
        We read them for you, and show the exact sentence behind every rating.
      </div>
      <div style={{ display: "flex", position: "relative", alignItems: "center", height: 44, marginTop: 30 }}>
        <div style={{ position: "absolute", left: 0, right: 0, top: 20, height: 3, background: PINK }} />
        {(["SEVERE", "EXTENSIVE", "MODERATE", "LIMITED"] as const).map((t) => (
          <div key={t} style={{ display: "flex", padding: "0 12px", marginLeft: t === "SEVERE" ? 48 : 64, background: PAPER }}>
            <TierShape tier={t} size={36} />
          </div>
        ))}
      </div>
    </OgFrame>,
    { ...size, fonts: await ogFonts() },
  )
}
