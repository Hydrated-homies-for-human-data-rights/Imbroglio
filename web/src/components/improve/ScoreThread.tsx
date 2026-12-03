import type { Tier } from "@/lib/api"

// A score as a thread from 0 to 100, with the rating bands under it so a
// reader sees when a change crosses into another rating. Two ways to read it:
//
//   gain (the business view): a knot where the site is now, then one pink
//     length per fix, biggest first, up to where all of them would take it.
//   loss (the report): a knot at 100, where every site starts, then one
//     length per answer that takes points off, down to the score.
//
// Drawn with plain elements, no script.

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
  mode = "gain",
  final,
}: {
  now: number // gain: the score today; loss: where it starts (100)
  tier: Tier // the rating at the emphasized knot (today's score)
  legs: Leg[]
  bands: Record<string, [number, number]>
  mode?: "gain" | "loss"
  // loss: the published score, when the rating's range holds it above where
  // the points alone end (the thread ends at the points, the knot at this)
  final?: number
}) {
  const pct = (n: number) => `${Math.min(Math.max(n, 0), 100)}%`
  const order: Tier[] = ["SEVERE", "EXTENSIVE", "MODERATE", "LIMITED"]
  const starts = legs.map((_, i) => (i === 0 ? now : legs[i - 1].to))
  const end = legs.length ? legs[legs.length - 1].to : now
  const summary =
    mode === "gain"
      ? `Now ${now} out of 100.` + legs.map((l) => ` ${l.to} after ${l.label}.`).join("")
      : `Starts at ${now}.` +
        legs.map((l, i) => ` Minus ${starts[i] - l.to} for ${l.label}, to ${l.to}.`).join("") +
        ` Score ${final ?? end} out of 100.`
  // the knot that carries the rating is today's score in both readings
  const main = mode === "gain" ? now : final ?? end
  const plain =
    mode === "gain"
      ? legs.map((l) => l.to)
      : [now, ...legs.slice(0, -1).map((l) => l.to), ...(main !== end ? [end] : [])]
  return (
    <figure className={`sthread is-${mode}`} role="img" aria-label={summary}>
      <div className="sthread-track">
        {legs.map((l, i) => {
          const a = Math.min(starts[i], l.to)
          const b = Math.max(starts[i], l.to)
          const edge = b >= 92 ? " end" : a <= 8 ? " start" : ""
          return (
            <span
              key={i}
              className={`sthread-leg${edge}`}
              style={{ left: pct(a), width: `calc(${pct(b)} - ${pct(a)})` }}
            >
              <span className="sthread-leg-label">
                {mode === "gain" ? "+" : "−"}
                {b - a} <span>{l.label}</span>
              </span>
            </span>
          )
        })}
        {plain.map((n, i) => (
          <i key={`${n}-${i}`} className={`sthread-knot${n >= 92 ? " end" : ""}`} style={{ left: pct(n) }}>
            <b>
              {n}
              {mode === "loss" && i === 0 && <span> start</span>}
            </b>
          </i>
        ))}
        <i className={`sthread-knot now tier${main >= 92 ? " end" : ""}`} data-tier={tier} style={{ left: pct(main) }}>
          <b>
            {main}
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
