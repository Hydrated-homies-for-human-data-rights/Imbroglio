import type { DocType, RubricInfo, Scorecard, Tier } from "./api"
import { answersOf, rateAnswers, type Answers, type Outcome } from "./tryRules"

// The view for the people who run a site (/site/{domain}/improve): each
// answer that takes points off, the sentences behind it, and what the rating
// would be if the documents gave a different answer. Every number comes from
// the same rules the report uses (tryRules.ts runs the scorer's rules on any
// set of answers), so nothing here can disagree with the published rating.

export type Excerpt = { text: string; full: string; document: DocType }

export type Step = {
  status: string
  text: string // the answer in the reader's words
  tier: Tier
  score: number | null
}

export type Fix = {
  check_id: string
  category: string // the category's display name
  question: string
  points: number
  now: string // what readers see today, in their words
  quotes: Excerpt[]
  // better answers, one per score level, nearest first
  steps: Step[]
}

export type Unanswered = { check_id: string; category: string; question: string; redFlag: boolean }

export type Plan = {
  now: { tier: Tier; score: number | null }
  best: Outcome | null // every fix made at once
  legs: { to: number; label: string; tier: Tier }[]
  fixes: Fix[]
  unanswered: Unanswered[]
  // red-flag questions answered, out of how many, and how many a rating needs
  redFlags: { answered: number; total: number; needed: number } | null
  // false when the rules couldn't reproduce the published rating, so no
  // what-if numbers are shown (the fixes still are, from the report)
  whatIf: boolean
}

const RATED = new Set(["severe", "high", "medium"])
const EXCERPT_WORDS = 28

// A long quote cut at a word near the limit, marked with an ellipsis. The
// full sentence stays available to open, so nothing is hidden.
export function excerpt(quote: string, words = EXCERPT_WORDS): string {
  const parts = quote.trim().split(/\s+/)
  if (parts.length <= words) return quote.trim()
  return parts.slice(0, words).join(" ").replace(/[,;:.]+$/, "") + " …"
}

export function improvePlan(rubric: RubricInfo, card: Scorecard): Plan {
  const checks = rubric.categories.flatMap((c) => c.checks.map((k) => ({ ...k, category: c.name })))
  const byId = new Map(checks.map((k) => [k.check_id, k]))
  const answers = answersOf(rubric, card)
  const now = { tier: card.headline, score: card.score?.value ?? null }
  const rate = (a: Answers) => rateAnswers(rubric, a)

  const fixes: Fix[] = (card.score?.deductions ?? []).map((d) => {
    const check = byId.get(d.check_id)
    // the sentences behind the answer that counts, from either document
    const quotes: Excerpt[] = card.categories
      .flatMap((c) => c.findings)
      .filter((f) => f.check_id === d.check_id && f.status === d.status)
      .flatMap((f) => f.quotes.map((q) => ({ text: excerpt(q), full: q, document: f.document })))
    const steps: Step[] = []
    if (check && answers) {
      // one better answer per score level: the first in the rubric's order,
      // preferring one that raises no concern at all
      const levels = [...new Set(check.statuses.map((s) => s.points ?? 0))]
        .filter((p) => p < d.points)
        .sort((a, b) => b - a)
      for (const level of levels) {
        const atLevel = check.statuses.filter((s) => (s.points ?? 0) === level && s.status !== d.status)
        const pick = atLevel.find((s) => !s.concern) ?? atLevel.find((s) => !RATED.has(s.concern ?? "")) ?? atLevel[0]
        if (!pick) continue
        const out = rate({ ...answers, [d.check_id]: pick.status })
        if (!out) continue
        steps.push({ status: pick.status, text: pick.plain ?? pick.meaning, tier: out.tier, score: out.score })
      }
    }
    return {
      check_id: d.check_id,
      category: check?.category ?? d.category,
      question: check?.question ?? "",
      points: d.points,
      now: d.plain ?? d.meaning,
      quotes,
      steps,
    }
  })

  // every fix made, one at a time, biggest first: where the score lands
  // after each (the thread on the page), and where it ends up
  let best: Outcome | null = null
  const legs: { to: number; label: string; tier: Tier }[] = []
  if (answers && fixes.length) {
    const all = { ...answers }
    for (const f of [...fixes].sort((a, b) => b.points - a.points)) {
      const last = f.steps[f.steps.length - 1]
      if (!last) continue
      all[f.check_id] = last.status
      const out = rate(all)
      if (out?.score != null) legs.push({ to: out.score, label: f.category, tier: out.tier })
      best = out
    }
  }

  const isRedFlag = (id: string) =>
    (byId.get(id)?.statuses ?? []).some((s) => s.concern === "severe" || s.concern === "high")
  const answeredIds = new Set(
    answers
      ? Object.keys(answers)
      : card.categories.flatMap((c) => c.findings.filter((f) => f.status !== "not_disclosed").map((f) => f.check_id)),
  )
  const unanswered: Unanswered[] = checks
    .filter((k) => !answeredIds.has(k.check_id))
    .map((k) => ({ check_id: k.check_id, category: k.category, question: k.question, redFlag: isRedFlag(k.check_id) }))
    .sort((a, b) => Number(b.redFlag) - Number(a.redFlag))

  const redIds = checks.filter((k) => isRedFlag(k.check_id)).map((k) => k.check_id)
  const redFlags = rubric.scoring
    ? {
        answered: redIds.filter((id) => answeredIds.has(id)).length,
        total: redIds.length,
        needed: rubric.scoring.min_high_answered,
      }
    : null

  return { now, best, legs, fixes, unanswered, redFlags, whatIf: answers !== null }
}
