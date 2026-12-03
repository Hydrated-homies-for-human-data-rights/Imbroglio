"use client"

import Link from "next/link"
import { useEffect, useRef, useState } from "react"
import type { CategoryScore, Evidence, Site, WhatYouCanDo } from "@/lib/api"
import "./report/report-page.css"
import { docName, shortDate, signed, withArticle } from "@/lib/format"
import { disputeUrl } from "@/lib/links"
import { requestText } from "@/lib/nextSteps"
import { Chevron, RatingMark, ratingOf } from "./design"
import { CATEGORY_ABOUT } from "./home/data"
import CopyRequest from "./CopyRequest"
import NextSteps from "./NextSteps"
import SitePageButton from "./SitePageButton"
import ScoreThread from "./improve/ScoreThread"
import ShareButton from "./ShareButton"

// Privacy report page, fed with /v1/sites/{domain}: first drawn from the UX
// team's design, now in the editorial register (report/report-page.css).
const DOC_WORDS = { privacy: "privacy policy", terms: "terms of service" } as const
const TAGS: Record<Evidence["provenance"], string> = {
  machine: "AI-generated",
  human: "Human-reviewed",
  agreed: "Agreed",
}

// Short names for the seven categories, for the at-a-glance row
const SHORT: Record<string, string> = {
  selling_sharing: "Selling",
  collection: "Collection",
  retention: "Retention",
  user_rights: "Your rights",
  security: "Security",
  ai_training: "AI training",
  government: "Government",
}

export default function Report({ site, bands = {} }: { site: Site; bands?: Record<string, [number, number]> }) {
  const card = site.scorecard!
  const headline = ratingOf[card.headline]
  // Which categories are open. Each one opens right under its own row, so
  // the quotes appear where the reader clicked. The worst one starts open to
  // show that a row opens.
  const first = card.categories.find((c) => c.name === card.headline_categories[0]) ?? card.categories[0]
  const [open, setOpen] = useState<Set<string>>(() => new Set(first ? [first.key] : []))
  const allOpen = open.size === card.categories.length
  const toggle = (key: string) =>
    setOpen((was) => {
      const next = new Set(was)
      if (next.has(key)) next.delete(key)
      else next.add(key)
      return next
    })
  // A rating that rests on one of the two documents says which, and why the
  // other isn't in it: not found, or found but not rated.
  const onlyOne =
    card.documents.length === 1
      ? { rated: card.documents[0], other: card.documents[0] === "privacy" ? ("terms" as const) : ("privacy" as const) }
      : null
  const score = card.score ?? null
  // The score as a thread from 100 down, one length per answer that takes
  // points off. The rating's range can hold the published score above where
  // the points alone end; the thread then shows both.
  const catName = new Map(card.categories.map((c) => [c.key, c.name]))
  const taken = score?.deductions ?? []
  const legs = taken.map((d, i) => ({
    to: Math.max(score!.starts_at - taken.slice(0, i + 1).reduce((t, x) => t + x.points, 0), 0),
    label: catName.get(d.category) ?? d.category,
  }))
  const shareText = `${site.domain} is rated ${headline}${score ? `, ${score.value}/100,` : ""} on Imbroglio, with the quotes from its own policy behind it.`

  // A link straight to a category (the extension's "read the quotes on the
  // full report" sends #<category key>) opens that category: on arrival,
  // and again if the hash changes while the page is open. A link to one
  // finding, ?doc=<type>#<check_id> (what the report-a-problem form records,
  // and the score's lines link to), opens its category and scrolls to it once
  // it is drawn. The address bar is the external system here, so the state
  // is set from its callbacks.
  const scrollTo = useRef<string | null>(null) // check_id:document
  useEffect(() => {
    const open = () => {
      const key = window.location.hash.slice(1)
      if (!key) return
      const target = card.categories.find((c) => c.key === key)
      if (target) {
        setOpen((was) => new Set(was).add(target.key))
        document.getElementById(key)?.scrollIntoView({ block: "start", behavior: "smooth" })
        return
      }
      const doc = new URLSearchParams(window.location.search).get("doc")
      const holder = card.categories.find((c) => c.findings.some((f) => f.check_id === key))
      const found =
        holder &&
        (holder.findings.find((f) => f.check_id === key && f.document === doc) ??
          holder.findings.find((f) => f.check_id === key))
      if (holder && found) {
        scrollTo.current = `${found.check_id}:${found.document}`
        setOpen((was) => new Set(was).add(holder.key))
      }
    }
    const soon = setTimeout(open, 0)
    window.addEventListener("hashchange", open)
    return () => {
      clearTimeout(soon)
      window.removeEventListener("hashchange", open)
    }
  }, [card.categories])
  // after a finding's category opens, bring the finding into view, once
  useEffect(() => {
    const want = scrollTo.current
    const el = want && document.querySelector(`[data-finding="${CSS.escape(want)}"]`)
    if (el) {
      scrollTo.current = null
      el.scrollIntoView({ block: "start", behavior: "smooth" })
    }
  }, [open])

  // The summary's lines that the score already lists as points off aren't
  // said twice: what's left is the rest of what the documents say.
  const plain = (t: string) => t.trim().replace(/\.$/, "").toLowerCase()
  const counted = new Set((score?.deductions ?? []).map((d) => plain(d.plain ?? d.meaning)))
  const also = (card.summary ?? []).filter((line) => !counted.has(plain(line)))

  return (
    <main id="main" className="rep">
      <p className="lbl mono">Privacy report · read {shortDate(card.analyzed_at)}</p>
      <div className="rep-head">
        <h1>{site.domain}</h1>
        <ShareButton path={`/site/${encodeURIComponent(site.domain)}`} text={shareText} />
      </div>

      <section className="verdict" aria-label="Rating">
        <div>
          <p className="lbl mono">Overall rating</p>
          <p className="rating-word tier" data-tier={card.headline}>
            {headline}
          </p>
          {score && (
            <p className="rating-score tier" data-tier={card.headline}>
              <b>{score.value}</b>
              <span>/100</span>
            </p>
          )}
          <p className="rating-why">
            {card.headline === "UNCLEAR"
              ? "Too few of the key questions were answered to rate this site."
              : `Set by ${card.headline_categories.join(", ")}`}
          </p>
          <p className="lbl mono glance-lbl">All seven at a glance</p>
          <ul className="glance">
            {card.categories.map((c) => (
              <li key={c.key}>
                <a href={`#${c.key}`} aria-label={`${c.name}: ${ratingOf[c.tier]}`}>
                  <i className="glance-mark" data-tier={c.tier} aria-hidden="true" />
                  <span>{SHORT[c.key] ?? c.name}</span>
                </a>
              </li>
            ))}
          </ul>
        </div>
        <div>
          {score ? (
            <>
              <p className="lbl mono">How the score adds up</p>
              {legs.length > 0 && (
                <ScoreThread
                  mode="loss"
                  now={score.starts_at}
                  final={score.value}
                  tier={card.headline}
                  legs={legs}
                  bands={bands}
                />
              )}
              <ol className="ledger">
                <li>
                  <span className="n">{score.starts_at}</span>
                  <span>to start</span>
                </li>
                {score.deductions.map((d) => (
                  <li key={d.check_id} className="off">
                    <span className="n">−{d.points}</span>
                    <a href={`#${d.check_id}`}>{d.plain ?? d.meaning}</a>
                  </li>
                ))}
                <li className="total">
                  <span className="n">{score.value}</span>
                  <span>
                    out of 100
                    {score.value !== score.unadjusted &&
                      ` (${signed(score.unadjusted)} kept at ${score.value}: ${withArticle(headline.toLowerCase())} site scores ${score.band[0]} to ${score.band[1]})`}
                  </span>
                </li>
              </ol>
            </>
          ) : (
            <>
              <p className="lbl mono">Why there’s no score</p>
              <p className="no-score">
                {card.headline === "UNCLEAR"
                  ? "We only score a site when enough of the key questions are answered, so saying little never scores well."
                  : "The documents don’t say enough about any category to score."}
              </p>
            </>
          )}
          {also.length > 0 && (
            <>
              <p className={`lbl mono${score ? " also-lbl" : ""}`}>{score ? "Also in the documents" : "In short"}</p>
              <ul className="also">
                {also.map((line) => (
                  <li key={line}>{line}</li>
                ))}
              </ul>
            </>
          )}
        </div>
      </section>

      <p className="facts">
        {site.documents.map((d) => (
          <a key={d.type} href={d.url} target="_blank" rel="noopener noreferrer">
            {d.type === "privacy" ? "Privacy policy" : "Terms of service"}
            <span aria-hidden="true"> ↗</span>
            <span className="sr-only"> (opens in a new tab)</span>
          </a>
        ))}
        <span>Every quote checked word for word</span>
        <span>Not legal advice</span>
        <Link href={disputeUrl(site.domain)}>Report a problem</Link>
      </p>
      {onlyOne && (
        <p className="note">
          Rated on their {DOC_WORDS[onlyOne.rated]} alone.{" "}
          {site.missing.includes(onlyOne.other)
            ? `We couldn’t find their ${DOC_WORDS[onlyOne.other]}.`
            : `We found their ${DOC_WORDS[onlyOne.other]} but couldn’t read it well enough to rate it.`}
        </p>
      )}

      <section className="cats" aria-labelledby="by-category">
        <div className="sec-head">
          <div>
            <h2 id="by-category">Category by category</h2>
            <p className="sec-lede">Open one to see the quotes behind its rating.</p>
          </div>
          <button
            type="button"
            onClick={() => setOpen(allOpen ? new Set() : new Set(card.categories.map((c) => c.key)))}
            className="text-btn"
          >
            {allOpen ? "Collapse all" : "Expand all"}
          </button>
        </div>
        <div className="cat-list">
          {card.categories.map((category) => {
            const isOpen = open.has(category.key)
            const rating = ratingOf[category.tier]
            return (
              <div key={category.key} id={category.key} className={`cat${isOpen ? " open" : ""}`}>
                <h3>
                  <button
                    type="button"
                    onClick={() => toggle(category.key)}
                    aria-expanded={isOpen}
                    aria-controls={`${category.key}-details`}
                    className="cat-row"
                  >
                    <span className="mark">
                      <RatingMark rating={rating} />
                    </span>
                    <span>
                      <span className="cat-name">{category.name}</span>
                      {/* what the category covers, in a reader's words */}
                      {CATEGORY_ABOUT[category.key] && <span className="cat-about">{CATEGORY_ABOUT[category.key]}</span>}
                    </span>
                    <span className="cat-tier tier mono" data-tier={category.tier}>
                      {rating}
                    </span>
                    <span className="chev">
                      <Chevron open={isOpen} />
                    </span>
                  </button>
                </h3>
                {isOpen && (
                  <div id={`${category.key}-details`} className="cat-body">
                    <CategoryDetails site={site} category={category} />
                  </div>
                )}
              </div>
            )
          })}
        </div>
      </section>

      {/* After the results, so the reader has seen why before being told
          what to do about it. */}
      <NextSteps site={site} className="next" />

      <nav className="rep-more" aria-label="More about this report">
        <Link href={`/site/${encodeURIComponent(site.domain)}/history`}>How these documents changed →</Link>
        <Link href="/how-we-score">How we score →</Link>
        <Link href={`/site/${encodeURIComponent(site.domain)}/improve`}>Run this site? See what costs it points →</Link>
      </nav>
    </main>
  )
}

// What opens under a category's row: the verified answers with their quotes,
// the site's own page for it, and what you can do.
function CategoryDetails({ site, category }: { site: Site; category: CategoryScore }) {
  // advice for this category, once per topic
  const advice = new Map<string, WhatYouCanDo>()
  for (const f of category.findings) {
    if (f.what_you_can_do) advice.set(f.what_you_can_do.learn_anchor, f.what_you_can_do)
  }
  const topics = [...advice.values()]
  // the site's own page for this category, when one was found on its site
  const ownPage = (site.links ?? []).find((l) => l.category === category.key)

  return (
    <>
      {category.findings.length > 0 ? (
        <ul className="finds">
          {category.findings.map((f, i) => {
            // the form can point at a finding that rests on a quote
            const report = f.quotes.length > 0 && f.status !== "not_disclosed" ? disputeUrl(site.domain, f) : undefined
            const title = f.plain ?? f.meaning
            return (
              <li
                key={`${f.check_id}-${f.document}-${i}`}
                data-finding={`${f.check_id}:${f.document}`}
                className={`find${f.concern === "info" ? " info" : f.exposure > 0 ? "" : " good"}`}
              >
                <p className="find-title">{title}</p>
                {f.quotes.map((quote) => (
                  <blockquote key={quote} className="serif">
                    “{quote}”
                  </blockquote>
                ))}
                <p className="find-meta mono">
                  <span>{docName(f.document)}</span>
                  {f.quotes.length > 0 && <span className="ok">Quote checked ✓</span>}
                  <span>{TAGS[f.provenance]}</span>
                  {report && (
                    <Link href={report} aria-label={`Report a problem with this finding: ${title}`}>
                      Report a problem
                    </Link>
                  )}
                </p>
              </li>
            )
          })}
        </ul>
      ) : (
        <p className="find-none">The documents don’t address this.</p>
      )}

      {/* What you can do: the site's own page for this when one was found on
          its homepage or policy, or a request to send them when not, then a
          link to the guide for each finding on /learn. */}
      {(ownPage || topics.length > 0) && (
        <div className="act">
          <p className="lbl mono">What you can do</p>
          <div className="act-row">
            {ownPage ? (
              <>
                <SitePageButton href={ownPage.url} text={ownPage.text} domain={site.domain} />
                <span className="act-note">
                  {ownPage.source === "known"
                    ? "Its own settings page, checked by the Imbroglio team."
                    : `Its own page, linked from its ${ownPage.source === "homepage" ? "homepage" : docName(ownPage.source).toLowerCase()}.`}
                </span>
              </>
            ) : (
              <>
                <CopyRequest request={requestText(category.key, site.domain)} />
                <span className="act-note">No page for this on {site.domain}, so ask them.</span>
              </>
            )}
          </div>
          {topics.length > 0 && (
            <div className="act-row">
              {topics.map((a) => (
                <Link key={a.learn_anchor} className="more" href={`/learn#${a.learn_anchor}`}>
                  {a.title} →
                </Link>
              ))}
            </div>
          )}
        </div>
      )}
    </>
  )
}
