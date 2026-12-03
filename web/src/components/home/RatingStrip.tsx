import type { Tier } from "@/lib/api"
import { TIER_WORD } from "./data"

// Every rated site in one strip, worst rating first: one length per rating,
// as wide as its share of the sites, each linking to its shelf below. The
// counts are written out under the strip, so the drawing never carries the
// numbers alone.

const ORDER: Tier[] = ["SEVERE", "EXTENSIVE", "MODERATE", "LIMITED", "UNCLEAR", "NOT_DISCLOSED"]

export default function RatingStrip({ tiers }: { tiers: Tier[] }) {
  const total = tiers.length
  const groups = ORDER.map((tier) => ({ tier, n: tiers.filter((t) => t === tier).length })).filter((g) => g.n > 0)
  if (!total) return null
  return (
    <figure className="rstrip" aria-label={`How the ${total} rated sites split across ratings`}>
      <div className="rstrip-bar" aria-hidden="true">
        {groups.map((g) => (
          <a key={g.tier} href={`#shelf-${g.tier}`} tabIndex={-1} data-tier={g.tier} style={{ flexGrow: g.n }} />
        ))}
      </div>
      <ul className="rstrip-key">
        {groups.map((g) => (
          <li key={g.tier}>
            <a href={`#shelf-${g.tier}`}>
              <span className={`verdict t-${g.tier}`}>
                <i className="mark" aria-hidden="true" />
                {TIER_WORD[g.tier]}
              </span>
              <b>{g.n}</b>
              <span className="pct">{Math.round((g.n / total) * 100)}%</span>
            </a>
          </li>
        ))}
      </ul>
    </figure>
  )
}
