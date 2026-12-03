import type { Metadata } from "next"
import Link from "next/link"
import { notFound, redirect } from "next/navigation"
import { Suspense, cache } from "react"
import ScoreThread from "@/components/improve/ScoreThread"
import SiteFrame from "@/components/report/SiteFrame"
import { getRubric, getSite, type Tier } from "@/lib/api"
import { cleanDomain, shortDate } from "@/lib/format"
import { improvePlan } from "@/lib/improve"
import { disputeUrl } from "@/lib/links"

// For the people who run a site: which answers cost it points, the
// sentences behind them, and what the rating would be if the documents said
// something else. Read-only, built from the same report and rules everyone
// sees; it tells a company what its documents say, not what to do.

const loadSite = cache(getSite)

const TIER_WORD: Record<string, string> = {
  SEVERE: "Severe", EXTENSIVE: "Extensive", MODERATE: "Moderate", LIMITED: "Limited",
  NOT_DISCLOSED: "Not disclosed", UNCLEAR: "Unclear",
}
const DOC = { privacy: "Privacy policy", terms: "Terms of service" } as const

async function domainOf(params: PageProps<"/site/[domain]/improve">["params"]): Promise<string> {
  let raw: string
  try {
    raw = decodeURIComponent((await params).domain)
  } catch {
    notFound()
  }
  return cleanDomain(raw) ?? notFound()
}

export async function generateMetadata({ params }: PageProps<"/site/[domain]/improve">): Promise<Metadata> {
  const domain = await domainOf(params)
  return {
    title: `What costs ${domain} points · Imbroglio`,
    description: `For the people who run ${domain}: the sentences in its privacy policy and terms that cost it points, and what the rating would be if they said something else.`,
    alternates: { canonical: `/site/${encodeURIComponent(domain)}/improve` },
  }
}

function Rating({ tier, score }: { tier: Tier; score: number | null }) {
  return (
    <span className="tier" data-tier={tier}>
      {TIER_WORD[tier] ?? tier}
      {score != null && ` ${score}`}
    </span>
  )
}

async function Improve({ params }: { params: PageProps<"/site/[domain]/improve">["params"] }) {
  const domain = await domainOf(params)
  const report = `/site/${encodeURIComponent(domain)}`
  let site, rubric
  try {
    ;[site, rubric] = await Promise.all([loadSite(domain), getRubric()])
  } catch {
    return (
      <>
        <h1>What costs {domain} points</h1>
        <p className="note">The analysis service is unavailable right now. Try again in a minute.</p>
      </>
    )
  }
  // not read yet: the report page is where a site gets requested
  if (site.state === "unknown") redirect(report)
  const card = site.scorecard
  if (!card) {
    return (
      <>
        <p className="lbl mono">For the people who run {domain}</p>
        <h1>{domain} isn’t rated yet</h1>
        <p className="imp-lede">Once we’ve read its privacy policy and terms, this page shows what costs it points.</p>
        <nav className="rep-more" aria-label="More about this site">
          <Link href={report}>Go to the {domain} page →</Link>
        </nav>
      </>
    )
  }

  const plan = improvePlan(rubric, card)
  const bands = rubric.scoring?.bands ?? {}
  const unclear = card.headline === "UNCLEAR"
  const red = plan.redFlags

  return (
    <>
      <p className="lbl mono">For the people who run {domain} · read {shortDate(card.analyzed_at)}</p>
      <h1>{unclear && !plan.fixes.length ? `Why ${domain} has no rating` : `What costs ${domain} points`}</h1>
      <p className="imp-lede">
        {plan.fixes.length
          ? "Each line is a sentence from your own documents, and what the rating would be if it said something else."
          : unclear
            ? "Your documents leave too many of the key questions unanswered to rate. Here’s which ones."
            : "Nothing in your documents costs you points."}
      </p>

      <section className="imp-now" aria-label="Where the score stands">
        <div>
          <p className="lbl mono">Now</p>
          <p className="rating-word tier" data-tier={card.headline}>
            {TIER_WORD[card.headline]}
          </p>
          {plan.now.score != null && (
            <p className="rating-score tier" data-tier={card.headline}>
              <b>{plan.now.score}</b>
              <span>/100</span>
            </p>
          )}
        </div>
        <div>
          {plan.now.score != null && plan.legs.length > 0 ? (
            <>
              <p className="lbl mono">With every change below</p>
              <ScoreThread now={plan.now.score} tier={card.headline} legs={plan.legs} bands={bands} />
            </>
          ) : unclear && red ? (
            <>
              <p className="lbl mono">Why there’s no score</p>
              <div className="imp-flags" role="img" aria-label={`${red.answered} of ${red.total} red-flag questions answered; a rating needs ${red.needed}.`}>
                {Array.from({ length: red.total }, (_, i) => (
                  <i key={i} className={i < red.answered ? "on" : i < red.needed ? "need" : ""} />
                ))}
              </div>
              <p className="imp-flags-note">
                Your documents answer <b>{red.answered} of {red.total}</b> red-flag questions. A rating needs {red.needed}.
                They’re marked below.
              </p>
            </>
          ) : (
            <p className="imp-flags-note">Nothing to change here.</p>
          )}
        </div>
      </section>

      {plan.fixes.length > 0 && (
        <section className="imp-sec" aria-labelledby="costs">
          <h2 id="costs">What costs points</h2>
          <ol className="imp-list">
            {plan.fixes.map((f) => (
              <li key={f.check_id} className="imp-item">
                <div>
                  <p className="imp-pts">−{f.points}</p>
                  <h3>{f.category}</h3>
                  <p className="imp-q">{f.question}</p>
                </div>
                <div>
                  <p className="lbl mono">Readers see</p>
                  <p className="imp-now-line">{f.now}</p>
                  {f.quotes.slice(0, 2).map((q) => (
                    <figure key={q.full} className="imp-quote">
                      <blockquote className="serif">“{q.text}”</blockquote>
                      <figcaption className="mono">
                        {DOC[q.document]}
                        {q.text !== q.full && (
                          <details>
                            <summary>Full sentence</summary>
                            <p className="serif">“{q.full}”</p>
                          </details>
                        )}
                      </figcaption>
                    </figure>
                  ))}
                  {f.steps.length > 0 && (
                    <>
                      <p className="lbl mono imp-if-lbl">If your documents said</p>
                      <ul className="imp-steps">
                        {f.steps.map((s) => (
                          <li key={s.status}>
                            <span>{s.text}</span>
                            <span className="imp-to">
                              <Rating tier={s.tier} score={s.score} />
                            </span>
                          </li>
                        ))}
                      </ul>
                    </>
                  )}
                  <Link className="imp-src" href={`${report}#${f.check_id}`}>
                    See it in the report →
                  </Link>
                </div>
              </li>
            ))}
          </ol>
        </section>
      )}

      {plan.unanswered.length > 0 && (
        <section className="imp-sec" aria-labelledby="unanswered">
          <h2 id="unanswered">What your documents don’t answer</h2>
          <p className="sec-lede">
            {unclear
              ? "Answering the red-flag ones clearly is what gets a site rated. Silence never scores well."
              : "No answer costs nothing, but readers can’t tell what you do."}
          </p>
          <ul className="imp-gaps">
            {plan.unanswered.map((u) => (
              <li key={u.check_id}>
                <span className="mono imp-gap-cat">
                  {u.category}
                  {u.redFlag && <b> · red flag</b>}
                </span>
                <span>{u.question}</span>
              </li>
            ))}
          </ul>
        </section>
      )}

      <section className="imp-sec" aria-labelledby="before">
        <h2 id="before">Before you change anything</h2>
        <ol className="imp-rules">
          <li>
            <span className="mono">01</span>
            <p>
              <b>Change what you do, then say so.</b> We quote what you publish. New words over the same practice
              don’t change what users agreed to.
            </p>
          </li>
          <li>
            <span className="mono">02</span>
            <p>
              <b>Tell us when it changes.</b> We keep every version we read. Send the new link through{" "}
              <Link href={disputeUrl(domain)}>Report a problem</Link> and we’ll read it again.
            </p>
          </li>
          <li>
            <span className="mono">03</span>
            <p>
              <b>Think we read it wrong?</b> Each finding in the report has its own Report a problem link.
            </p>
          </li>
        </ol>
        <p className="note">
          This is what your documents say under our <Link href="/how-we-score">published rules</Link>. It isn’t legal
          advice or a judgment of your intentions.
        </p>
      </section>

      <nav className="rep-more" aria-label="More about this site">
        <Link href={report}>Back to the {domain} report →</Link>
        <Link href="/how-we-score">How we score →</Link>
      </nav>
    </>
  )
}

export default function ImprovePage({ params }: PageProps<"/site/[domain]/improve">) {
  return (
    <SiteFrame>
      <main id="main" className="rep imp">
        <Suspense fallback={<p className="note">Loading…</p>}>
          <Improve params={params} />
        </Suspense>
      </main>
    </SiteFrame>
  )
}
