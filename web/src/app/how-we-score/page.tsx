import type { Metadata } from "next"
import Link from "next/link"
import { connection } from "next/server"
import { Suspense, cache } from "react"
import { BottomBar, Masthead, Verdict } from "@/components/home/chrome"
import { TIER_WORD } from "@/components/home/data"
import { Reach } from "@/components/home/reach"
import Thread, { type Stop } from "@/components/home/Thread"
import OpenFromHash from "@/components/score/OpenFromHash"
import TryRules, { type Preset } from "@/components/score/TryRules"
import ScaleDrawing from "@/components/score/ScaleDrawing"
import { getRubric, getSite, type RubricInfo } from "@/lib/api"
import { signed } from "@/lib/format"
import { answersOf } from "@/lib/tryRules"
import "@/components/home/home.css"
import "@/components/home/pages.css"
import "@/components/home/score.css"

export const metadata: Metadata = {
  title: "How we score · Imbroglio",
  description:
    "One sentence followed from a privacy policy to a rating, the scorer's rules to try for yourself, and how accurate it is.",
}

// "How we score" (requirement F5). The four steps in one row first, then one
// real sentence followed down the thread through them (each step folded until
// a reader opens it), then the scorer's rules to try: every
// question and answer comes from the API at request time (GET /v1/rubric),
// so this page can never disagree with the scorer.

// From the sheet down to the four steps, along them to the left, then down
// the left rail past the folded steps.
const ROUTE: Stop[] = [
  { id: "sheet", side: "bottom" },
  { id: "steps", side: "left" },
  { id: "rail-top", side: "center" },
  { id: "rail-bottom", side: "center" },
]

// The worked example: tiktok.com's U.S. privacy policy as stored, version 996.
// The quote is the verified evidence for its rubric v0.3 AI training answer.
const EX = {
  domain: "tiktok.com",
  title: "U.S. Privacy Policy",
  updated: "July 15, 2026",
  version: 996,
  fetched: "2026-10-28",
  lines: 90,
  chars: "27,176",
  sha: "6f2a…c41e",
  line: 37,
  before: "To review, support, improve, and develop the Services, and ",
  quote:
    "train, test, and improve technology, such as machine learning models and algorithms, including by analyzing how people are using the Services; conducting research; soliciting feedback; monitoring your activity and usage across the devices you use to access the Services; and scanning, analyzing, and reviewing user content, messages, AI interactions, and associated metadata.",
  check: "trains_ai_on_user_data",
  status: "private_content",
  meaning: "Users’ private content or AI conversations are used to train AI models",
  evidence: ["train", "machine learning"],
  // the part of the quote the hero shows; it must stay a piece of `quote`
  excerpt: "train, test, and improve technology, such as machine learning models and algorithms",
}

// Measured figures, with when they were measured. Update these with each new
// measurement; docs/evaluation.md has the details behind each one.
// `rubric` is the rubric the figure was measured on, when it depends on one.
const MEASUREMENTS: {
  figure: string
  value: number
  target?: number
  targetLabel?: string
  what: string
  when: string
  rubric?: string
}[] = [
  {
    figure: "99.4%",
    value: 99.4,
    target: 95,
    targetLabel: "target 95%",
    what: "of the 8,407 quotes the model cited across 559 sites were found word for word in the stored document.",
    when: "Nov 2, 2026",
    rubric: "v0.2",
  },
  {
    figure: "78.7%",
    value: 78.7,
    what: "of those quotes also contained one of the question’s evidence words, so they are about the question asked. Only quotes that pass both checks are shown; the rest are kept for review.",
    when: "Nov 2, 2026",
    rubric: "v0.2",
  },
  {
    figure: "88.4%",
    value: 88.4,
    target: 90,
    targetLabel: "target 90%",
    what: "of answers came out the same in all three runs when 50 privacy policies were analyzed three times each. Overall ratings matched in 66% of documents.",
    when: "Oct 30, 2026",
    rubric: "v0.2",
  },
  { figure: "79%", value: 79, what: "of 86 reachable sites from a random sample of 100 had their privacy policy found.", when: "Oct 2026" },
  { figure: "19 of 20", value: 95, what: "sites in the feasibility sample had their privacy policy found and extracted correctly.", when: "Sep 2026" },
  {
    figure: "0.765",
    value: 76.5,
    target: 70,
    targetLabel: "target 0.70",
    what: "macro F1 for the baseline policy text classifier on the OPP-115 benchmark. Not yet used in live ratings.",
    when: "Oct 2026",
  },
  {
    figure: "93.8%",
    value: 93.8,
    what: "of the points where ToS;DR’s human reviewers and we answer the same question came out the same, on 297 sites they have fully graded (578 of 616). Their points were matched to our questions by rules we wrote, and the 38 disagreements are being checked by hand.",
    when: "Nov 30, 2026",
    rubric: "v0.3",
  },
]

// one fetch of each per request, however many sections use it
const rubricNow = cache(async () => {
  await connection() // read at request time, never baked in at build
  return getRubric().catch(() => null)
})
const exampleNow = cache(async () => {
  await connection()
  return getSite(EX.domain).catch(() => null)
})

const findCheck = (rubric: RubricInfo, id: string) =>
  rubric.categories.flatMap((c) => c.checks).find((k) => k.check_id === id)

// Stop 2: the question's fixed answers, the chosen one marked.
async function AskedAnswers() {
  const rubric = await rubricNow()
  const check = rubric && findCheck(rubric, EX.check)
  if (!check) return <ChosenOnly />
  return (
    <div className="ex-card">
      <div className="ex-q">
        <span className="mono">{check.check_id}</span>
        <p>{check.question}</p>
      </div>
      <ul className="ex-answers">
        {check.statuses.map((s) => (
          <li key={s.status} className={s.status === EX.status ? "on" : undefined}>
            <Verdict tier={s.tier} />
            <span>{s.meaning}</span>
          </li>
        ))}
        <li>
          <Verdict tier="NOT_DISCLOSED" />
          <span>The documents don’t address this</span>
        </li>
      </ul>
    </div>
  )
}
function ChosenOnly() {
  return (
    <div className="ex-card">
      <div className="ex-q">
        <span className="mono">{EX.check}</span>
        <p>Does the company use users’ data or content to train AI or machine-learning models, and which data?</p>
      </div>
      <ul className="ex-answers">
        <li className="on">
          <Verdict tier="EXTENSIVE" />
          <span>{EX.meaning}</span>
        </li>
      </ul>
    </div>
  )
}

// Stop 5: the site's rating as published today.
async function SiteNow() {
  const site = await exampleNow()
  const card = site?.scorecard
  if (!card) return <SiteFallback />
  const ded = card.score?.deductions ?? []
  return (
    <>
      <div className="ex-card ex-site">
        <span className="ex-domain">{EX.domain}</span>
        <Verdict tier={card.headline} score={card.score?.value} />
        <Link href={`/site/${EX.domain}`}>See the report</Link>
      </div>
      {card.score && ded.length > 0 && (
        <div className="ex-math">
          <p>Its score starts at {card.score.starts_at} and loses points for each concern:</p>
          <ul>
            {ded.map((d) => (
              <li key={d.check_id}>
                <span className="mono">−{d.points}</span>
                {d.plain ?? d.meaning}
              </li>
            ))}
          </ul>
          <p>
            {card.score.unadjusted === card.score.value
              ? `That leaves ${card.score.value}.`
              : `That leaves ${signed(card.score.unadjusted)}, kept inside ${TIER_WORD[card.headline]}’s range of ${card.score.band[0]} to ${card.score.band[1]}: ${card.score.value}.`}
          </p>
        </div>
      )}
    </>
  )
}
function SiteFallback() {
  return (
    <div className="ex-card ex-site">
      <span className="ex-domain">{EX.domain}</span>
      <Verdict tier="EXTENSIVE" />
      <Link href={`/site/${EX.domain}`}>See the report</Link>
    </div>
  )
}

// "Try the rules", and the scorer's exact wording under a fold.
async function Rules() {
  const rubric = await rubricNow()
  if (!rubric?.scoring) return <RulesFallback rubric={rubric} />
  const presets: Preset[] = [{ label: "A policy that says nothing", answers: {} }]
  const site = await exampleNow()
  const fromSite = site?.scorecard ? answersOf(rubric, site.scorecard) : null
  if (fromSite) presets.unshift({ label: `${EX.domain}, as rated`, answers: fromSite })
  const protective: Record<string, string> = {}
  for (const c of rubric.categories)
    for (const k of c.checks) {
      const s = k.statuses.find((x) => x.tier === "LIMITED")
      if (s) protective[k.check_id] = s.status
    }
  presets.push({ label: "Every answer protective", answers: protective })
  return (
    <>
      <TryRules rubric={rubric} presets={presets} />
      <ExactRules rubric={rubric} />
    </>
  )
}

function ExactRules({ rubric }: { rubric: RubricInfo }) {
  return (
    <details className="exact" id="rules">
      <summary>
        The scorer’s rules, word for word{" "}
        <span className="mono">
          scorer {rubric.scorer_version} · rubric {rubric.rubric_version}
        </span>
      </summary>
      <ol>
        {rubric.rules.map((r) => (
          <li key={r}>{r}</li>
        ))}
      </ol>
      <dl className="exact-tiers">
        {rubric.tiers.map((t) => (
          <div key={t.tier}>
            <dt>
              <Verdict tier={t.tier} />
            </dt>
            <dd>{t.meaning}</dd>
          </div>
        ))}
      </dl>
    </details>
  )
}

function RulesFallback({ rubric }: { rubric?: RubricInfo | null }) {
  return (
    <div className="try-off">
      <p>
        Try the rules is unavailable right now. In short: a site starts at 100 and loses 65 points for each severe
        concern, 42 for each high one and 12 for each medium one. Any severe concern or two high ones make it Severe,
        one high concern Extensive, any medium one Moderate. It is Limited only when nothing takes points off and
        enough of the key questions were answered; otherwise it is Unclear, with no score.
      </p>
      {rubric && <ExactRules rubric={rubric} />}
    </div>
  )
}

export default function HowWeScore() {
  return (
    <div className="home page score">
      <Thread route={ROUTE} />
      <Masthead current="/how-we-score" />
      <main className="page-main" id="main">
        <section className="hero" aria-labelledby="hws-h1">
          <div className="eyebrow mono">How we score</div>
          <h1 id="hws-h1">Every rating is a sentence you can check.</h1>
          {/* the sentence itself, set across the page like an exhibit: where it
              came from in the margin, the words the rating rests on in pink */}
          <figure className="exhibit">
            <figcaption className="exhibit-meta mono">
              <span className="exhibit-site">{EX.domain}</span>
              <span>{EX.title}</span>
              <span>
                v{EX.version} · stored {EX.fetched}
              </span>
              <span className="exhibit-line">line {EX.line}, shortened</span>
            </figcaption>
            <blockquote className="exhibit-text serif">
              <p>
                <span className="lead-in">… and </span>
                <mark>{EX.excerpt}</mark>
                <span className="lead-in"> …</span>
              </p>
            </blockquote>
            <i data-thread="sheet" className="sheet-anchor" aria-hidden="true" />
          </figure>
          <p className="lede">We ask every policy the same fourteen questions, and every answer has to quote it.</p>
        </section>

        <section className="part short" aria-labelledby="short-h">
          <p className="eyebrow mono">The short version</p>
          <h2 id="short-h">Four steps from a policy to a rating.</h2>
          <div className="method-line" data-thread="steps" aria-hidden="true" />
          <ol className="stations">
            <Reach as="li" className="station">
              <div className="n">1</div>
              <h3>Save</h3>
              <p>We keep the exact policy from the site, and every version after it.</p>
              <span className="station-ex mono">
                v{EX.version} · saved {EX.fetched}
              </span>
              <a href="#step-1">See this step</a>
            </Reach>
            <Reach as="li" className="station">
              <div className="n">2</div>
              <h3>Ask</h3>
              <p>A model answers the same fourteen questions for every site, and has to quote the policy.</p>
              <span className="station-ex mono">14 questions · every answer quoted</span>
              <a href="#step-2">See this step</a>
            </Reach>
            <Reach as="li" className="station">
              <div className="n">3</div>
              <h3>Check</h3>
              <p>Our code throws out any quote that isn’t in the policy word for word.</p>
              <span className="station-ex mono">✓ line {EX.line}, word for word</span>
              <a href="#step-3">See this step</a>
            </Reach>
            <Reach as="li" className="station">
              <div className="n">4</div>
              <h3>Rate</h3>
              <p>Published rules turn the answers into a rating and a score. No AI decides it.</p>
              <span className="station-ex">
                <Verdict tier="EXTENSIVE" />
              </span>
              <a href="#step-4">See this step</a>
            </Reach>
          </ol>
        </section>

        <OpenFromHash />
        <div className="body">
          <div className="rail" aria-hidden="true">
            <i data-thread="rail-top" style={{ position: "absolute", left: "50%", top: 0 }} />
            <i data-thread="rail-bottom" style={{ position: "absolute", left: "50%", bottom: 0 }} />
          </div>
          <div>
            <p className="follow">
              <span className="eyebrow mono">Step by step</span> One sentence from {EX.domain}’s policy, through all
              four steps.
            </p>
            <ol className="stops">
              <Reach as="li" className="stop">
                <details id="step-1" className="step">
                  <summary>
                    <span className="n mono">01 · Save</span>
                    <h2>We store the exact text, and every version after it.</h2>
                    <span className="say">
                      Each version is fingerprinted, so a quiet rewrite gets caught and rated again.
                    </span>
                  </summary>
                  <dl className="ex-card ex-record mono">
                    <div>
                      <dt>Site</dt>
                      <dd>{EX.domain}</dd>
                    </div>
                    <div>
                      <dt>Document</dt>
                      <dd>
                        {EX.title} (updated {EX.updated})
                      </dd>
                    </div>
                    <div>
                      <dt>Version</dt>
                      <dd>
                        {EX.version}, fetched {EX.fetched}
                      </dd>
                    </div>
                    <div>
                      <dt>Size</dt>
                      <dd>
                        {EX.lines} lines · {EX.chars} characters
                      </dd>
                    </div>
                    <div>
                      <dt>Fingerprint</dt>
                      <dd>sha256 {EX.sha}</dd>
                    </div>
                  </dl>
                </details>
              </Reach>

              <Reach as="li" className="stop">
                <details id="step-2" className="step">
                  <summary>
                    <span className="n mono">02 · Ask</span>
                    <h2>A model picks one answer from a fixed list, and has to quote.</h2>
                    <span className="say">
                      Fourteen questions, the same for every site.
                    </span>
                  </summary>
                  <Suspense fallback={<ChosenOnly />}>
                    <AskedAnswers />
                  </Suspense>
                </details>
              </Reach>

              <Reach as="li" className="stop">
                <details id="step-3" className="step">
                  <summary>
                    <span className="n mono">03 · Check</span>
                    <h2>The quote has to be there, word for word, and on topic.</h2>
                    <span className="say">
                      Curly quotes are forgiven. A changed word or a dropped “not” is not.
                    </span>
                  </summary>
                  <ul className="ex-card ex-checks">
                    <li>
                      <span className="ok" aria-label="Passed">
                        ✓
                      </span>
                      <span>
                        Found word for word in version {EX.version}, line {EX.line}.
                      </span>
                    </li>
                    <li>
                      <span className="ok" aria-label="Passed">
                        ✓
                      </span>
                      <span>
                        About the question: it contains the question’s evidence words{" "}
                        {EX.evidence.map((w, i) => (
                          <span key={w}>
                            {i > 0 && " and "}“<mark>{w}</mark>”
                          </span>
                        ))}
                        .
                      </span>
                    </li>
                    <li className="fail">
                      <span className="no" aria-label="Would fail">
                        ✕
                      </span>
                      <span>
                        What would fail: “we do not train models on your content” cited for a yes, or a sentence about
                        cookies cited for this question. Thrown out, never shown, never scored.
                      </span>
                    </li>
                  </ul>
                </details>
              </Reach>

              <Reach as="li" className="stop">
                <details id="step-4" className="step">
                  <summary>
                    <span className="n mono">04 · Rate</span>
                    <h2>Plain code turns the answers into a rating.</h2>
                    <span className="say">
                      Every answer’s rating is set in advance, and a site is never rated below its worst category.
                    </span>
                  </summary>
                  <div className="ex-flow">
                    <div className="ex-card">
                      <span>Private content or AI conversations used for training</span>
                      <span className="concern">
                        <Verdict tier="EXTENSIVE" /> high concern
                      </span>
                    </div>
                    <span className="arrow" aria-hidden="true">
                      →
                    </span>
                    <div className="ex-card">
                      <span>AI and model training</span>
                      <Verdict tier="EXTENSIVE" />
                    </div>
                  </div>
                  <Suspense fallback={<SiteFallback />}>
                    <SiteNow />
                  </Suspense>
                </details>
              </Reach>
            </ol>
          </div>
        </div>

        <section className="part" id="try" aria-labelledby="try-h">
          <p className="eyebrow mono">The scale</p>
          <h2 id="try-h">
            From 100, minus what the documents allow. <span className="try-mark">Try it.</span>
          </h2>
          <p className="part-lede">
            A site starts at 100 and loses 65 points for each severe concern, 42 for each high one and 12 for each
            medium one.
          </p>
          <Suspense fallback={null}>
            <ScaleDrawing />
          </Suspense>
          <Suspense fallback={<RulesFallback />}>
            <Rules />
          </Suspense>
        </section>

        <section className="part" id="accuracy" aria-labelledby="acc-h">
          <p className="eyebrow mono">Measured, not asserted</p>
          <h2 id="acc-h">How accurate it is, including where it falls short.</h2>
          <ul className="ledger">
            {MEASUREMENTS.map((m) => {
              const miss = m.target != null && m.value < m.target
              return (
                <li key={m.figure}>
                  <span className={`fig${miss ? " miss" : ""}`}>{m.figure}</span>
                  <span className="what">
                    {m.what}{" "}
                    <span className="when">
                      Measured {m.when}
                      {m.rubric && ` on rubric ${m.rubric}`}.
                    </span>
                  </span>
                  <span className="meter">
                    <span className="bar" aria-hidden="true">
                      <i className={miss ? "miss" : undefined} style={{ width: `${m.value}%` }} />
                      {m.target != null && (
                        <b style={{ left: `${m.target}%` }}>
                          <em className="mono">{m.targetLabel}</em>
                        </b>
                      )}
                    </span>
                    <span className={`res${miss ? " miss" : m.target != null ? " met" : ""}`}>
                      {m.target == null ? "No target set" : miss ? `Short of its ${m.targetLabel}` : `Meets its ${m.targetLabel}`}
                    </span>
                  </span>
                </li>
              )
            })}
          </ul>
          <p className="part-note">
            A figure that falls short is published with its method, not rounded up.
          </p>
        </section>

        <section className="part closing" aria-label="What a rating is and isn’t">
          <div>
            <p className="eyebrow mono">What a rating is not</p>
            <p>It describes what the documents said on the date shown. It is not:</p>
            <ul className="nots">
              <li>a judgment of a company’s intentions</li>
              <li>a measure of what really happens to your data</li>
              <li>legal advice</li>
            </ul>
            <p>Saying nothing is never counted as good: Not disclosed is always its own answer.</p>
          </div>
          <div>
            <p className="eyebrow mono">If we got something wrong</p>
            <p>
              <Link href="/report">Report a problem</Link> with any rating. We reread it against the stored document,
              and if the quote doesn’t hold up, we withdraw it.
            </p>
          </div>
        </section>
      </main>
      <BottomBar />
    </div>
  )
}
