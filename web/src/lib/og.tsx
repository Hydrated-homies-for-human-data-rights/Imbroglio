import { cacheLife } from "next/cache"
import { readFile } from "node:fs/promises"
import { join } from "node:path"
import type { ReactNode } from "react"
import type { Tier } from "@/lib/api"

// Shared pieces of the link preview images (opengraph-image.tsx): the card
// a chat app or social site shows when someone pastes an imbroglio.io link.
// Drawn by next/og, which takes inline styles only and needs its fonts as
// static ttf/otf/woff files, not the site's variable woff2: assets/fonts holds
// Instrument Sans (500, 600, 700) and IBM Plex Mono (500), cut from
// app/fonts with fontTools (OFL, licences alongside).

export const OG_SIZE = { width: 1200, height: 630 }

// as an ArrayBuffer, which the cache below can store
const font = async (file: string) => {
  const b = await readFile(join(process.cwd(), "assets/fonts", file))
  return b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength) as ArrayBuffer
}

// The files never change between deploys, so they are read once and cached
// instead of on every image: that read is what kept even the fixed front
// page preview from being prerendered.
export async function ogFonts() {
  "use cache"
  cacheLife("max")
  const [medium, semi, bold, mono] = await Promise.all([
    font("instrument-sans-latin-500-normal.woff"),
    font("instrument-sans-latin-600-normal.woff"),
    font("instrument-sans-latin-700-normal.woff"),
    font("ibm-plex-mono-latin-500-normal.woff"),
  ])
  return [
    { name: "Instrument Sans", data: medium, weight: 500 as const, style: "normal" as const },
    { name: "Instrument Sans", data: semi, weight: 600 as const, style: "normal" as const },
    { name: "Instrument Sans", data: bold, weight: 700 as const, style: "normal" as const },
    { name: "IBM Plex Mono", data: mono, weight: 500 as const, style: "normal" as const },
  ]
}

export const MONO = "IBM Plex Mono"

// The website's colors (components/design.tsx, components/home/home.css).
export const INK = "#0f253a"
export const MUTED = "#5a6b7e"
export const FAINT = "#647180"
export const PAPER = "#f5f7f9"
export const PINK = "#f79ac0"
export const PIN = "#c0392b"
export const TIER_COLOR: Record<Tier, string> = {
  SEVERE: "#b73329",
  EXTENSIVE: "#b25615",
  MODERATE: "#546579",
  LIMITED: "#39704e",
  NOT_DISCLOSED: "#667182",
  UNCLEAR: "#6b7280",
  INFO: "#6b7280",
}
export const TIER_WORD: Record<Tier, string> = {
  SEVERE: "Severe",
  EXTENSIVE: "Extensive",
  MODERATE: "Moderate",
  LIMITED: "Limited",
  NOT_DISCLOSED: "Not disclosed",
  UNCLEAR: "Unclear",
  INFO: "Info",
}

// Each rating's shape, as on the site, so the card never relies on color alone.
export function TierShape({ tier, size }: { tier: Tier; size: number }) {
  const c = TIER_COLOR[tier]
  const shape =
    tier === "SEVERE" ? (
      <rect x="3" y="3" width="18" height="18" rx="2" fill={c} />
    ) : tier === "EXTENSIVE" ? (
      <path d="M12 2.5 22.5 21h-21z" fill={c} />
    ) : tier === "LIMITED" ? (
      <circle cx="12" cy="12" r="9" fill="none" stroke={c} strokeWidth="2.6" />
    ) : tier === "NOT_DISCLOSED" ? (
      <rect x="3" y="3" width="18" height="18" fill="none" stroke={c} strokeWidth="2" strokeDasharray="4 3" />
    ) : tier === "UNCLEAR" || tier === "INFO" ? (
      // a ring with a "?" or an "i", as on the site: never Moderate's filled dot
      <g fill="none" stroke={c} strokeWidth="2.2" strokeLinecap="round">
        <circle cx="12" cy="12" r="9.5" />
        {tier === "UNCLEAR" ? (
          <>
            <path d="M9.4 9.4a2.7 2.7 0 1 1 3.9 2.4c-.8.4-1.3 1-1.3 1.9v.6" />
            <circle cx="12" cy="17.2" r="0.4" fill={c} />
          </>
        ) : (
          <>
            <circle cx="12" cy="7.6" r="0.4" fill={c} />
            <path d="M12 11v6" />
          </>
        )}
      </g>
    ) : (
      <circle cx="12" cy="12" r="9.5" fill={c} />
    )
  return (
    <svg width={size} height={size} viewBox="0 0 24 24">
      {shape}
    </svg>
  )
}

// Cut a line of text that would run past two lines on a card at a word, so a
// long finding ends in "…" instead of being clipped mid-word by the frame.
export function clip(text: string, max = 140) {
  if (text.length <= max) return text
  const cut = text.slice(0, max - 1)
  const at = cut.lastIndexOf(" ")
  return `${(at > max * 0.6 ? cut.slice(0, at) : cut).replace(/[\s,;:.]+$/, "")}…`
}

// The wordmark as on the site (components/Wordmark.tsx): the dotted-i glyph
// (components/LogoGlyph.tsx, same paths) and "mbroglio", no period.
function OgWordmark() {
  return (
    <div style={{ display: "flex", alignItems: "center", fontSize: 46, fontWeight: 700, letterSpacing: -1.4, color: "#000" }}>
      <svg width="14" height="35" viewBox="380 160 270 670" style={{ marginTop: 6, marginRight: 1 }}>
        <circle cx="544" cy="260" r="92" fill={PIN} />
        <path
          fill="#000"
          d="M450 398C478 382 530 378 560 402C588 425 585 465 565 505L492 632C478 658 485 690 510 705C527 715 545 715 560 710L583 795C555 815 525 823 497 822C450 821 410 800 393 760C378 723 385 670 405 630L478 492C492 465 485 448 470 440C460 434 446 432 436 433Z"
        />
      </svg>
      mbroglio
    </div>
  )
}

// A small uppercase label in the mono face, like the site's eyebrows.
export function OgLabel({ children }: { children: ReactNode }) {
  return (
    <div style={{ display: "flex", fontFamily: MONO, fontSize: 20, fontWeight: 500, letterSpacing: 3, color: MUTED }}>
      {children}
    </div>
  )
}

// The frame every card shares: the pink masthead with the wordmark, the
// content, and a mono footer line.
export function OgFrame({ children, footer }: { children: ReactNode; footer: string }) {
  return (
    <div style={{ width: "100%", height: "100%", display: "flex", flexDirection: "column", background: PAPER, fontFamily: "Instrument Sans", color: INK }}>
      <div style={{ height: 88, flexShrink: 0, background: PINK, display: "flex", alignItems: "center", padding: "0 64px" }}>
        <OgWordmark />
      </div>
      <div style={{ flex: 1, display: "flex", flexDirection: "column", padding: "44px 64px 0", overflow: "hidden" }}>{children}</div>
      <div style={{ display: "flex", padding: "0 64px 36px", fontFamily: MONO, fontSize: 18, fontWeight: 500, color: MUTED }}>{footer}</div>
    </div>
  )
}
