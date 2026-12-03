import Link from "next/link"
import { Suspense, cache } from "react"
import { connection } from "next/server"
import { BottomBar, Masthead, Verdict } from "@/components/home/chrome"
import Knot from "@/components/home/Knot"
import { Reach } from "@/components/home/reach"
import Thread, { type Stop } from "@/components/home/Thread"
import {
  ANALYZED,
  CATEGORY_ABOUT,
  CLAUSES,
  EXCERPT,
  FALLBACK_HEADLINE,
  FIGURES,
  FIRST_THREAD,
  INDEX,
  READING,
  RECENT,
  RECENT_AS_OF,
  showable,
  TIER_SHORT,
  TIER_WORD,
} from "@/components/home/data"
import "@/components/home/home.css"
import { getRecent, getSite, type Tier } from "@/lib/api"
import { storeUrl } from "@/lib/store"

// The front page: "Nobody reads privacy policies." The opening screen says
// what Imbroglio is and gives one thing to do: try it on a site. One pink line runs from the tangle
// on the opening screen through a real policy, the verdict it earned, how the
// verdict was reached, the sites rated most recently, and back to a search
// box. Scrolling draws the line (components/home/Thread.tsx). Everything on
// the page is real: the excerpt is tiktok.com's stored policy and the
// verdicts are the live ones, with components/home/data.ts as the fallback.

// Where the thread goes, in order, through elements marked data-thread.
// It leaves the knot on the right so it never crosses the headline, drops to
// the first finding's line, runs along it to the left gutter, and goes on to
// the document. Vertical runs sit in the gutter either side of every band,
// clear of the text; the one through the document is its own rail, and the
// thread leaves it below the sheet rather than straight down into the next
// heading.
const ROUTE: Stop[] = [
  { id: "knot", side: "right" },
  { id: "first", side: "left" },
  { id: "doc-top", side: "center" },
  { id: "doc-bottom", side: "center" },
  { id: "doc-exit", side: "left" },
  { id: "index-top", side: "center" },
  { id: "index-bottom", side: "center" },
  { id: "method", side: "left" },
  { id: "method", side: "right" },
  { id: "recent-top", side: "center" },
  { id: "recent-bottom", side: "center" },
  { id: "close-l", side: "center" },
  { id: "close-r", side: "center" },
]

// The opening screen's search: one framed box with a label that says what it
// does, a worded button, and three rated sites to start from.
const STARTERS = ["duolingo.com", "facebook.com", "prezi.com"]

function TryIt() {
  return (
    <div className="try-it">
      <form action="/search" className="try-box" role="search">
        <label htmlFor="q">Try it on a site you use</label>
        <div className="try-row">
          <input id="q" name="q" placeholder="duolingo.com, spotify.com, your bank…" autoComplete="off" />
          <button type="submit">Read it for me</button>
        </div>
      </form>
      <p className="try-starters">
        Or start with one:{" "}
        {STARTERS.map((d, i) => (
          // Each link keeps its trailing dot on its own line, so a narrow
          // screen never starts a line with a dot.
          <span key={d}>
            <span className="starter">
              <Link href={`/site/${d}`} className="mono">
                {d}
              </Link>
              {i < STARTERS.length - 1 && <span className="dot" aria-hidden="true">{"  ·"}</span>}
            </span>
            {i < STARTERS.length - 1 && " "}
          </span>
        ))}
      </p>
      <p className="try-ext">
        Want it while you browse? <a href="#get-extension">Add Imbroglio to Chrome</a>
      </p>
    </div>
  )
}

// The extension, shown rather than described: a Chrome toolbar on a sign-up
// page, and the rating hanging off the Imbroglio icon on the thread, pinned
// like the tags beside the policy further down. The rating and finding are
// the real ones for the front page's example (data.ts), not made up.
function ExtensionDemo() {
  return (
    <figure
      className="ext-demo"
      role="img"
      aria-label={`A Chrome window on ${EXCERPT.domain}'s sign-up page. The Imbroglio icon in the toolbar shows ${TIER_WORD[FIRST_THREAD.tier]}: ${FIRST_THREAD.why}.`}
    >
      <div className="ext-window" aria-hidden="true">
        <div className="ext-bar">
          <span className="ext-lights">
            <i />
            <i />
            <i />
          </span>
          <span className="ext-url mono">{EXCERPT.domain}/signup</span>
          <span className="ext-icon">
            <svg viewBox="380 160 270 670">
              <circle cx="544" cy="260" r="92" fill="#c0392b" />
              <path
                fill="currentColor"
                d="M450 398C478 382 530 378 560 402C588 425 585 465 565 505L492 632C478 658 485 690 510 705C527 715 545 715 560 710L583 795C555 815 525 823 497 822C450 821 410 800 393 760C378 723 385 670 405 630L478 492C492 465 485 448 470 440C460 434 446 432 436 433Z"
              />
            </svg>
          </span>
        </div>
        <div className="ext-page">
          <span className="ext-line w60" />
          <span className="ext-line w80" />
          <span className="ext-line w40" />
          <span className="ext-field" />
          <span className="ext-field" />
          <span className="ext-signup">Sign up</span>
        </div>
        <svg className="ext-string" viewBox="0 0 60 120" preserveAspectRatio="none">
          <path d="M48 0 C 52 30, 18 40, 26 70 S 40 104, 30 120" />
        </svg>
        <div className="ext-tag">
          <span className="ext-tag-domain mono">{EXCERPT.domain}</span>
          <Verdict tier={FIRST_THREAD.tier} big />
          <span className="ext-tag-why">
            {FIRST_THREAD.category}: {FIRST_THREAD.why}
          </span>
        </div>
      </div>
    </figure>
  )
}

function Search({ wide = false, label }: { wide?: boolean; label: string }) {
  return (
    <form action="/search" className={`search${wide ? " wide" : ""}`} role="search">
      <label className="sr-only" htmlFor={wide ? "q-close" : "q"}>
        {label}
      </label>
      <input id={wide ? "q-close" : "q"} name="q" placeholder="Search a site or service" autoComplete="off" />
      <button type="submit" aria-label="Search">
        ↵
      </button>
      {wide && (
        <>
          <i data-thread="close-l" style={{ position: "absolute", left: 0, bottom: 0 }} />
          <i data-thread="close-r" style={{ position: "absolute", right: 0, bottom: 0 }} />
        </>
      )}
    </form>
  )
}

type IndexRow = (typeof INDEX)[number]
type IndexData = { rows: IndexRow[]; headline: Tier; score: number | null; analyzed: string; live: boolean }

const STATIC_INDEX: IndexData = {
  rows: INDEX,
  headline: FALLBACK_HEADLINE,
  score: null,
  analyzed: ANALYZED,
  live: false,
}

// The excerpt site's live report, if the API answers in time: one fetch per
// request, shared by the opening card's score and the ratings list.
const liveSite = cache(async () => {
  await connection() // per request, never at build time
  const timeout = new Promise<null>((resolve) => setTimeout(() => resolve(null), 3000))
  return Promise.race([getSite(EXCERPT.domain).catch(() => null), timeout])
})

// The live scorecard for the excerpt's site.
async function liveIndex(): Promise<IndexData> {
  const site = await liveSite()
  const sc = site?.scorecard ?? null
  if (!sc) return STATIC_INDEX
  const rows = INDEX.map((row) => {
    const live = sc.categories.find((c) => c.key === row.key)
    return { ...row, name: live?.name ?? row.name, tier: live?.tier ?? row.tier }
  })
  return { rows, headline: sc.headline, score: sc.score?.value ?? null, analyzed: sc.analyzed_at.slice(0, 10), live: true }
}

const reportHref = `/site/${EXCERPT.domain}`

// The verdict section's body. Rendered inside Suspense so the page is
// prerendered and only this part waits on the API, with the stored copy as
// the fallback while it loads (or when the API is down).
function IndexBody({ index }: { index: IndexData }) {
  return (
    <>
      <p className="lede">
        <Verdict tier={index.headline} score={index.score} /> overall. Each category links to the sentence in the
        policy it’s based on.
        {index.live ? "" : " (From our saved copy; the full report has the current ratings.)"}
      </p>
      <ol className="spine-list">
        <span className="rail" aria-hidden="true">
          <i data-thread="index-top" style={{ position: "absolute", top: 0 }} />
          <i data-thread="index-bottom" style={{ position: "absolute", bottom: 0 }} />
        </span>
        {index.rows.map((row) => (
          <Reach as="li" key={row.key}>
            <span className="name">
              <Link href={`${reportHref}#${row.key}`}>{row.name}</Link>
            </span>
            <span className="why">{row.why}</span>
            <Verdict tier={row.tier} />
            <span className="ref mono meta">
              <Link href={`${reportHref}#${row.key}`}>line {row.line} ↑</Link>
            </span>
          </Reach>
        ))}
      </ol>
      <p className="meta mono after-list">
        {EXCERPT.domain} · analyzed {index.analyzed} · <Link href="/how-we-score">how we score</Link>
      </p>
    </>
  )
}

async function LiveIndexBody() {
  return <IndexBody index={await liveIndex()} />
}

type RecentRow = { domain: string; tier: Tier; why: string; score: number | null; when: string }

const STATIC_RECENT: RecentRow[] = RECENT.map((s) => ({ ...s, score: null, when: RECENT_AS_OF }))

// The latest sites through the pipeline, from the API (GET /v1/recent), with
// the hand-kept list as the fallback while it loads or when it is down. The
// same front-page gate (showable) applies to both.
async function liveRecent(): Promise<RecentRow[]> {
  await connection()
  const timeout = new Promise<null>((resolve) => setTimeout(() => resolve(null), 3000))
  const got = await Promise.race([getRecent(25).catch(() => null), timeout])
  const rows = (got?.sites ?? [])
    .filter((s) => s.headline && showable(s.domain))
    .slice(0, 9)
    .map((s) => ({
      domain: s.domain,
      tier: s.headline as Tier,
      why:
        (s.reason && s.reason.charAt(0).toLowerCase() + s.reason.slice(1).replace(/\.$/, "")) ??
        (s.headline === "UNCLEAR"
          ? "too few of the key questions answered"
          : s.concerns.length
            ? s.concerns.join(", ").toLowerCase()
            : "no points taken off"),
      score: s.score ?? null,
      when: (s.analyzed_at ?? "").slice(0, 10),
    }))
  return rows.length ? rows : STATIC_RECENT
}

function RecentRows({ rows }: { rows: RecentRow[] }) {
  return (
    <>
      {rows.map((s) => (
        <Reach as="li" key={s.domain}>
          <span className="name">
            <Link href={`/site/${s.domain}`}>{s.domain}</Link>
          </span>
          <span className="why">{s.why}</span>
          <Verdict tier={s.tier} score={s.score} />
          <span className="ref mono meta">{s.when}</span>
        </Reach>
      ))}
    </>
  )
}

async function LiveRecentRows() {
  return <RecentRows rows={await liveRecent()} />
}

// Why nobody reads them: minutes to read one site's documents against
// minutes to read its rating, drawn to the same scale (data.ts READING).
function ReadingTime() {
  const { wpm, site, typical, rating } = READING
  const min = (words: number) => words / wpm
  const total = site.privacy + site.terms
  const longest = min(total)
  const pct = (words: number) => `${(min(words) / longest) * 100}%`
  const words = (n: number) => `${n.toLocaleString("en-US")} words`
  const label = (n: number) => `${Math.round(min(n))} min`
  return (
    <section className="band reading" aria-labelledby="reading-h">
      <div className="eyebrow mono">Why nobody reads them</div>
      <h2 id="reading-h">
        {Math.round(longest)} minutes to read {site.name}’s. Under a minute to read ours.
      </h2>
      <ul className="read-rows">
        <li>
          <span className="read-what">
            {site.name}’s privacy policy and terms
            <small>
              {words(total)}: <span className="key-policy">policy {site.privacy.toLocaleString("en-US")}</span>,{" "}
              <span className="key-terms">terms {site.terms.toLocaleString("en-US")}</span>
            </small>
          </span>
          <span className="read-bar">
            <i style={{ width: pct(site.privacy) }} />
            <i className="terms" style={{ width: pct(site.terms) }} />
          </span>
          <b className="read-min">{label(total)}</b>
        </li>
        <li>
          <span className="read-what">
            The typical site we rate
            <small>{words(typical.words)}</small>
          </span>
          <span className="read-bar">
            <i style={{ width: pct(typical.words) }} />
          </span>
          <b className="read-min">{label(typical.words)}</b>
        </li>
        <li className="ours">
          <span className="read-what">
            {site.name}’s rating on Imbroglio
            <small>about {rating} words</small>
          </span>
          <span className="read-bar">
            <i style={{ width: pct(rating) }} />
          </span>
          <b className="read-min">{Math.round(min(rating) * 60)} sec</b>
        </li>
      </ul>
      <p className="read-note">
        At {wpm} words a minute, the average adult reading speed (
        <a href={READING.source} target="_blank" rel="noopener noreferrer">
          Brysbaert, 2019
        </a>
        ). Word counts from the documents we store, {READING.measured}. Typical is the middle of the{" "}
        {typical.sites} sites we have both documents for.
      </p>
    </section>
  )
}

export default function Home() {
  return (
    <div className="home">
      <Thread route={ROUTE} />

      <Masthead />

      <main id="main">
      <section className="opening" aria-labelledby="h1">
        <Knot />
        <h1 id="h1">Nobody reads privacy policies.</h1>
        <p className="subtitle">Know what you agreed to.</p>
        <p className="sub">We read them for you, and show the exact sentence behind every rating.</p>
        <TryIt />
      </section>

      {/* The thread leaves the knot, comes down past the search and runs along this line to the left gutter. */}
      <section className="band first" aria-hidden="true">
        <div className="first-line" data-thread="first" />
      </section>

      <section className="band checks" aria-labelledby="checks-h">
        <div className="checks-head">
          <h2 id="checks-h">Seven things we check in every policy</h2>
          <Link href="/how-we-score">How we score them</Link>
        </div>
        <ol className="checks-list">
          {INDEX.map((row, i) => (
            <li key={row.key}>
              <span className="n mono">{String(i + 1).padStart(2, "0")}</span>
              <h3>{row.name}</h3>
              <p>{CATEGORY_ABOUT[row.key]}</p>
            </li>
          ))}
        </ol>
      </section>

      <section className="band get-ext" id="get-extension" aria-labelledby="ext-h">
        <div className="get-ext-inner">
          <ExtensionDemo />
          <div className="get-ext-text">
            <h2 id="ext-h">Catch it before you click Sign&nbsp;up.</h2>
            <p>The Chrome extension pins the rating to every site you visit.</p>
            <a className="get-ext-button" href={storeUrl() ?? "/extension"}>
              Add to Chrome, free
            </a>
            <p className="get-ext-fine">No account. It checks ratings without telling us which site you’re on.</p>
          </div>
        </div>
      </section>

      <ReadingTime />

      <section className="band" aria-labelledby="doc-h">
        <div className="eyebrow mono">A real policy</div>
        <h2 id="doc-h">Read along with us.</h2>
        <p className="lede">
          This is {EXCERPT.domain}’s actual privacy policy. As you scroll, the sentences behind each rating light up,
          and the rating appears beside them, with what it means.
        </p>
        <div className="doc-grid">
          <div className="doc-sheet" aria-hidden="true" />
          <div className="doc-rail" aria-hidden="true">
            <i data-thread="doc-top" style={{ top: -22 }} />
            <i data-thread="doc-bottom" style={{ bottom: 0 }} />
          </div>
          <div className="doc-head">
            <div className="meta mono" style={{ letterSpacing: "0.25em", textTransform: "uppercase", color: "var(--muted)" }}>
              {EXCERPT.title} · {EXCERPT.domain} · last updated {EXCERPT.updated}
            </div>
            <div className="meta mono">
              version {EXCERPT.version} · saved {EXCERPT.fetched} · {EXCERPT.lines} lines
            </div>
          </div>
          {CLAUSES.map((c) => (
            <ClauseRow key={c.line} clause={c} />
          ))}
          <div className="doc-foot meta mono">
            the policy continues · {EXCERPT.questions} questions asked · {EXCERPT.answered} answered with a quote we
            checked · <Link href={reportHref}>full report →</Link>
          </div>
        </div>
        <div className="doc-exit" data-thread="doc-exit" aria-hidden="true" />
      </section>

      <section className="band" aria-labelledby="index-h">
        <div className="eyebrow mono">The ratings</div>
        <h2 id="index-h">How {EXCERPT.domain} did on all seven</h2>
        <Suspense fallback={<IndexBody index={STATIC_INDEX} />}>
          <LiveIndexBody />
        </Suspense>
      </section>

      <section className="band method" aria-labelledby="method-h">
        <div className="eyebrow mono">How it works</div>
        <h2 id="method-h">Three steps you can check yourself</h2>
        <div className="method-line" data-thread="method" aria-hidden="true" />
        <div className="stations">
          <Reach className="station">
            <div className="n">1</div>
            <h3>We save the policy, every version</h3>
            <p>
              We copy the privacy policy and terms straight from the site and keep every version, so if a company
              quietly changes them, we notice and note the date.
            </p>
            <div className="artifact doc mono">
              {EXCERPT.domain} · privacy policy
              <span className="meta">
                version {EXCERPT.version} · saved {EXCERPT.fetched}
              </span>
            </div>
          </Reach>
          <Reach className="station">
            <div className="n">2</div>
            <h3>An AI answers questions, quoting the policy</h3>
            <p>
              It answers {EXCERPT.questions} questions about the policy, and every answer has to point to the exact
              sentence it’s based on. Our code checks that sentence is really there, word for word. If it isn’t, the
              answer is thrown out.
            </p>
            <div className="artifact quote serif">
              “{FIRST_THREAD.quote}”
              <span className="meta mono">line {FIRST_THREAD.line} of the policy · checked word for word ✓</span>
            </div>
          </Reach>
          <Reach className="station">
            <div className="n">3</div>
            <h3>Published rules turn the answers into a rating</h3>
            <p>
              Rules anyone can read turn the answers into a rating and a score out of 100. The AI never decides the
              rating.
            </p>
            <div className="artifact">
              <Verdict tier={FIRST_THREAD.tier} big />
              <div className="meta mono" style={{ marginTop: 6 }}>
                {FIRST_THREAD.why.charAt(0).toUpperCase() + FIRST_THREAD.why.slice(1)} → {TIER_WORD[FIRST_THREAD.tier]} ·{" "}
                <Link href="/how-we-score">see every rule</Link>
              </div>
            </div>
          </Reach>
        </div>
      </section>

      <section className="band figures" aria-labelledby="fig-h">
        <div className="eyebrow mono" id="fig-h">
          Figures
        </div>
        <h2 className="fig-head">How often the quotes hold up</h2>
        <ul className="fig-row">
          <li>
            <b>{FIGURES.quotes.toLocaleString("en-US")}</b>
            <span className="fig-bar is-blank" aria-hidden="true" />
            <span>quotes the AI cited, across {FIGURES.sites} sites</span>
          </li>
          <Figure value={Number(FIGURES.found)} target={95} label="really in the policy, word for word" />
          <Figure value={Number(FIGURES.onTopic)} label="also clearly on topic. Only these are shown" />
          <Figure value={Number(FIGURES.consistency)} target={90} label="the same answers on three separate reads of 50 policies" />
        </ul>
        <p className="meta mono" style={{ fontSize: 11, marginTop: 12 }}>
          measured on rubric {FIGURES.rubric} · quotes {FIGURES.measured} · consistency {FIGURES.consistencyMeasured} ·{" "}
          <Link href="/how-we-score">how we score</Link>
        </p>
      </section>

      <section className="band" id="recent" aria-labelledby="recent-h">
        <div className="eyebrow mono">Most recently rated</div>
        <h2 id="recent-h">The latest sites through the pipeline</h2>
        <p className="lede">Every row opens the report with the quotes behind it.</p>
        <ol className="spine-list">
          <span className="rail" aria-hidden="true">
            <i data-thread="recent-top" style={{ position: "absolute", top: 0 }} />
            <i data-thread="recent-bottom" style={{ position: "absolute", bottom: 0 }} />
          </span>
          <Suspense fallback={<RecentRows rows={STATIC_RECENT} />}>
            <LiveRecentRows />
          </Suspense>
        </ol>
        <p className="spine-more">
          <Link href="/sites">Every site we’ve rated, worst first →</Link>
        </p>
      </section>

      <section className="band close" aria-labelledby="close-h">
        <h2 id="close-h">Pull another thread.</h2>
        <Search wide label="Search a site or service" />
      </section>
      </main>

      <BottomBar />
    </div>
  )
}

// One measured percentage: the number large, a bar filled to it, and a tick
// at the target when there is one, so a reader sees at a glance whether it
// was met.
function Figure({ value, target, label }: { value: number; target?: number; label: string }) {
  const met = target === undefined || value >= target
  return (
    <li>
      <b>
        {value}
        <small>%</small>
      </b>
      <span className="fig-bar" aria-hidden="true">
        <i style={{ width: `${value}%` }} />
        {target !== undefined && <em style={{ left: `${target}%` }} />}
      </span>
      <span>
        {label}
        {target !== undefined && (
          <span className={met ? "fig-met" : "fig-short"}>
            target {target}%, {met ? "met" : "just short"}
          </span>
        )}
      </span>
    </li>
  )
}

function ClauseRow({ clause }: { clause: (typeof CLAUSES)[number] }) {
  // Short pieces of the verified quote, with an ellipsis wherever any of
  // the line is left out: before the first piece, between pieces, and after
  // the last. A piece that isn't in the quote, in order, would misquote the
  // policy, so then the whole quote is shown instead.
  const start = clause.quoteStart ?? 0
  const quote = clause.text.slice(start, start + clause.quoteChars)
  let at = 0
  const valid = clause.excerpt.length > 0 && clause.excerpt.every((piece) => {
    const i = quote.indexOf(piece, at)
    if (i < 0) return false
    at = i + piece.length
    return true
  })
  const pieces = valid ? clause.excerpt : [quote]
  const lead = !clause.text.startsWith(pieces[0])
  const trail = !clause.text.endsWith(pieces[pieces.length - 1])
  return (
    <>
      <Reach className="clause">
        <span className="num meta mono">{clause.line}</span>
        <p className="serif">
          {lead && <span className="gap">… </span>}
          {pieces.map((piece, i) => (
            <span key={piece}>
              {i > 0 && <span className="gap"> … </span>}
              <span className="tint">{piece}</span>
            </span>
          ))}
          {trail && <span className="gap"> …</span>}
        </p>
        <span className="tie" aria-hidden="true" />
      </Reach>
      <Link
        href={`${reportHref}#${clause.key}`}
        className="pin-tag"
        aria-label={`${clause.category}: ${TIER_WORD[clause.tier]}, line ${clause.line}`}
      >
        <span className="cat mono">{clause.category}</span>
        <Verdict tier={clause.tier} />
        <span className="note mono">
          line {clause.line} · {clause.note}
        </span>
        <span className="about">
          <span>{CATEGORY_ABOUT[clause.key]}</span>
          <span>
            <b>{TIER_WORD[clause.tier]}:</b> {TIER_SHORT[clause.tier]}
          </span>
        </span>
      </Link>
    </>
  )
}
