import { scoreBands } from "@/lib/bands"

// How we score's scale as a picture: the 0 to 100 line with its four rating
// ranges, and above it how far one concern of each size takes a site from
// 100. The point values are the scorer's (the lede above says the same in
// words); the ranges come from the live rubric.

const STEPS = [
  { label: "One medium concern", points: 12 },
  { label: "One high concern", points: 42 },
  { label: "One severe concern", points: 65 },
]
const BAND_WORD: Record<string, string> = {
  SEVERE: "Severe",
  EXTENSIVE: "Extensive",
  MODERATE: "Moderate",
  LIMITED: "Limited",
}

export default async function ScaleDrawing() {
  const bands = await scoreBands()
  const tierAt = (n: number) => Object.entries(bands).find(([, [lo, hi]]) => n >= lo && n <= hi)?.[0]
  return (
    <figure
      className="scale-draw"
      aria-label={STEPS.map((s) => `${s.label}: 100 minus ${s.points} is ${100 - s.points}.`).join(" ")}
    >
      <ul aria-hidden="true">
        {STEPS.map((s) => {
          const to = 100 - s.points
          const tier = tierAt(to)
          return (
            <li key={s.label}>
              <span className="scale-what">{s.label}</span>
              <span className="scale-line">
                <span className="scale-leg" style={{ left: `${to}%`, width: `${s.points}%` }}>
                  <em>−{s.points}</em>
                </span>
                <i className="scale-knot tier" data-tier={tier} style={{ left: `${to}%` }}>
                  <b>
                    {to}
                    {tier && <span> {BAND_WORD[tier]}</span>}
                  </b>
                </i>
                <i className="scale-knot start" style={{ left: "100%" }} />
              </span>
            </li>
          )
        })}
      </ul>
      <div className="scale-bands" aria-hidden="true">
        {Object.entries(bands)
          .sort((a, b) => a[1][0] - b[1][0])
          .map(([t, [lo, hi]]) => (
            <span key={t} className="tier" data-tier={t} style={{ left: `${lo}%`, width: `${hi - lo}%` }}>
              {BAND_WORD[t] ?? t} <small>{lo} to {hi}</small>
            </span>
          ))}
      </div>
    </figure>
  )
}
