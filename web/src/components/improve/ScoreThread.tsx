import type { Tier } from "@/lib/api"

// The score as a thread from 0 to 100: a knot where the site is now, then
// one pink length per fix, biggest first, up to where all of them would take
// it. The rating bands sit under the thread so a reader sees when a fix
// crosses into a better rating. Drawn with plain elements, no script.

export type Leg = { to: number; label: string }

const BAND_WORD: Partial<Record<Tier, string>> = {
  SEVERE: "Severe",
  EXTENSIVE: "Extensive",
  MODERATE: "Moderate",
  LIMITED: "Limited",
}

export default function ScoreThread({
  now,
  tier,
  legs,
  bands,
}: {
  now: number
  tier: Tier
  legs: Leg[]
  bands: Record<string, [number, number]>
}) {
  const pct = (n: number) => `${Math.min(Math.max(n, 0), 100)}%`
  const order: Tier[] = ["SEVERE", "EXTENSIVE", "MODERATE", "LIMITED"]
  const summary =
    `Now ${now} out of 100.` +
    legs.map((l) => ` ${l.to} after ${l.label}.`).join("")
  const starts = legs.map((_, i) => (i === 0 ? now : legs[i - 1].to))
  return (
    <figure className="sthread" role="img" aria-label={summary}>
      <div className="sthread-track">
        {legs.map((l, i) => {
          const start = starts[i]
          return (
            <span
              key={l.label}
              className={`sthread-leg${l.to >= 92 ? " end" : ""}`}
              style={{ left: pct(start), width: `calc(${pct(l.to)} - ${pct(start)})` }}
            >
              <span className="sthread-leg-label">
                +{l.to - start} <span>{l.label}</span>
              </span>
            </span>
          )
        })}
        {legs.map((l) => (
          <i key={l.label} className="sthread-knot" style={{ left: pct(l.to) }}>
            <b>{l.to}</b>
          </i>
        ))}
        <i className="sthread-knot now tier" data-tier={tier} style={{ left: pct(now) }}>
          <b>
            {now}
            <span> now</span>
          </b>
        </i>
      </div>
      <div className="sthread-bands" aria-hidden="true">
        {order
          .filter((t) => bands[t])
          .map((t) => (
            <span
              key={t}
              className="tier"
              data-tier={t}
              style={{ left: pct(bands[t][0]), width: `calc(${pct(bands[t][1])} - ${pct(bands[t][0])})` }}
            >
              {BAND_WORD[t]}
            </span>
          ))}
      </div>
    </figure>
  )
}
