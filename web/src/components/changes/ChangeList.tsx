"use client"

import Link from "next/link"
import { Fragment, useMemo, useState } from "react"
import type { ChangeTopic, PolicyChange } from "@/lib/api"
import Marked from "./Marked"
import RatingMove from "./RatingMove"
import { QUOTED } from "./quoted"

const TOPICS: { key: ChangeTopic; label: string }[] = [
  { key: "keeping", label: "Keeping and deleting" },
  { key: "selling", label: "Selling and sharing" },
  { key: "ads", label: "Ads and tracking" },
  { key: "ai", label: "AI" },
  { key: "money", label: "Fees and renewals" },
  { key: "sensitive", label: "Health, faces, children" },
  { key: "court", label: "Going to court" },
]

const LEADS = 5 // changes quoted per week; the rest are named
const WEEKS = 3 // weeks shown before "Show earlier weeks"

const DAY = 86_400_000
const docWord = (t: PolicyChange["type"]) => (t === "privacy" ? "privacy policy" : "terms")
const day = (d: Date | string, year = false) =>
  new Date(d).toLocaleDateString("en-US", { month: "long", day: "numeric", ...(year && { year: "numeric" }), timeZone: "UTC" })
const history = (domain: string) => `/site/${encodeURIComponent(domain)}/history`

// Monday of the week a change was found in, in UTC like every date we show
function monday(iso: string): number {
  const d = new Date(iso)
  const at = Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate())
  return at - ((d.getUTCDay() + 6) % 7) * DAY
}

function Entry({ c, topic }: { c: PolicyChange; topic: ChangeTopic | null }) {
  const edit = (topic && c.edits.find((e) => e.topics.includes(topic))) || c.edits[0]
  const more = c.sentences - 1
  return (
    <li className="chg">
      <div className="chg-who">
        <h3>
          <Link href={history(c.domains[0])}>{c.domains.map((d, i) => (
              <Fragment key={d}>
                {i > 0 && " and "}
                {/* a long address breaks at its dot, not inside a word */}
                {d.split(".").map((part, k) => (
                  <Fragment key={k}>
                    {k > 0 && (
                      <>
                        <wbr />.
                      </>
                    )}
                    {part}
                  </Fragment>
                ))}
              </Fragment>
            ))}</Link>
        </h3>
        <p>
          {docWord(c.type)}, {day(c.found_at)}
        </p>
        {c.rating && <RatingMove rating={c.rating} />}
      </div>
      <div className="chg-said">
        <blockquote className="serif">
          <Marked edit={edit} />
        </blockquote>
        {more > 0 && (
          <Link className="chg-more" href={history(c.domains[0])}>
            {more} more sentence{more === 1 ? "" : "s"} changed
          </Link>
        )}
      </div>
    </li>
  )
}

export default function ChangeList({ changes }: { changes: PolicyChange[] }) {
  const [topic, setTopic] = useState<ChangeTopic | null>(null)
  const [all, setAll] = useState(false)
  const counts = useMemo(
    () => TOPICS.map((t) => ({ ...t, n: changes.filter((c) => c.topics.includes(t.key)).length })).sort((a, b) => b.n - a.n),
    [changes],
  )
  const most = Math.max(1, ...counts.map((t) => t.n))

  const weeks = useMemo(() => {
    const by = new Map<number, PolicyChange[]>()
    for (const c of changes) {
      if (topic && !c.topics.includes(topic)) continue
      const w = monday(c.found_at)
      by.set(w, [...(by.get(w) ?? []), c])
    }
    return [...by]
      .sort(([a], [b]) => b - a)
      .map(([start, list]) => {
        // under a topic, only a change whose quoted sentences are about it can be quoted for it
        const quotable = (c: PolicyChange) => c.weight >= QUOTED && (!topic || c.edits.some((e) => e.topics.includes(topic)))
        const ranked = [...list].sort((a, b) => Number(!!b.rating) - Number(!!a.rating) || b.weight - a.weight)
        const lead = ranked
          .filter(quotable)
          // one quote per site a week
          .filter((c, i, l) => l.findIndex((o) => o.domains[0] === c.domains[0]) === i)
          .slice(0, LEADS)
        const rest = [...new Set(ranked.filter((c) => !lead.includes(c)).flatMap((c) => c.domains))]
          .filter((d) => !lead.some((c) => c.domains.includes(d)))
          .sort()
        return { start, n: new Set(list.flatMap((c) => c.domains)).size, lead, rest }
      })
  }, [changes, topic])
  const shown = all ? weeks : weeks.slice(0, WEEKS)

  return (
    <>
      <section className="chg-topics" aria-labelledby="chg-topics-h">
        <h2 id="chg-topics-h">What the changes were about</h2>
        <ul>
          {counts.map((t) => (
            <li key={t.key}>
              <button type="button" aria-pressed={topic === t.key} onClick={() => setTopic(topic === t.key ? null : t.key)}>
                <span className="name">{t.label}</span>
                <span className="line" aria-hidden="true">
                  <i style={{ width: `${(t.n / most) * 100}%` }} />
                </span>
                <span className="n">
                  {t.n}
                  <span className="sr-only"> changes</span>
                </span>
              </button>
            </li>
          ))}
        </ul>
        <p className="note" aria-live="polite">
          {topic ? (
            <>
              Showing only {TOPICS.find((t) => t.key === topic)!.label.toLowerCase().replace(/^ai$/, "AI")}.{" "}
              <button type="button" className="clear" onClick={() => setTopic(null)}>
                Show everything
              </button>
            </>
          ) : (
            "Pick one to see only those. A change can be about more than one."
          )}
        </p>
      </section>

      <div className="chg-weeks">
        {shown.map((w) => (
          <section className="chg-week" key={w.start} aria-labelledby={`w${w.start}`}>
            <h2 id={`w${w.start}`}>
              Week of {day(new Date(w.start))}
              <span>
                {w.n} site{w.n === 1 ? "" : "s"}
              </span>
            </h2>
            {w.lead.length > 0 && (
              <ul>
                {w.lead.map((c) => (
                  <Entry key={c.id} c={c} topic={topic} />
                ))}
              </ul>
            )}
            {w.rest.length > 0 && (
              <p className="chg-rest">
                <b>{w.lead.length ? "Also changed:" : "Changed:"}</b>{" "}
                {w.rest.map((d, i) => (
                  <span key={d}>
                    <Link href={history(d)}>{d}</Link>
                    {i < w.rest.length - 1 && ", "}
                  </span>
                ))}
              </p>
            )}
          </section>
        ))}
      </div>
      {!all && weeks.length > WEEKS && (
        <button type="button" className="chg-earlier" onClick={() => setAll(true)}>
          Show {weeks.length - WEEKS} earlier week{weeks.length - WEEKS === 1 ? "" : "s"}
        </button>
      )}
    </>
  )
}
