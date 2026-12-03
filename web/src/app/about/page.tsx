import type { Metadata } from "next"
import Link from "next/link"
import { Suspense } from "react"
import { Chapter } from "@/components/home/Page"
import { BottomBar, Masthead } from "@/components/home/chrome"
import Knot from "@/components/home/Knot"
import Thread, { type Stop } from "@/components/home/Thread"
import { FIGURES } from "@/components/home/data"
import { Reach } from "@/components/home/reach"
import { ratedSites } from "@/components/home/ratedSites"
import "@/components/home/home.css"
import "@/components/home/pages.css"
import "@/components/home/about.css"

export const metadata: Metadata = {
  title: "About · Imbroglio",
  description: "Who makes Imbroglio and where it started.",
}

// The story told along one thread. It leaves the knot beside the headline,
// runs under the lede into the left rail, down past every chapter (each one's
// pin lights as the tip passes) and out along the search line at the end.
// Drawn once on load, by the clock, not by the scroll.
const ROUTE: Stop[] = [
  { id: "knot", side: "right" },
  { id: "rail-top", side: "center" },
  { id: "rail-bottom", side: "center" },
  { id: "close-l", side: "center" },
  { id: "close-r", side: "center" },
]

// Everything here comes from the project proposal and team agreement; the
// figures are the same ones the front page shows (components/home/data.ts),
// and the count of rated sites is the every-site page's (ratedSites).
const TEAM = [
  { name: "Gage Gunn", role: "Technical lead. Extraction, hosting, the API." },
  { name: "Sam Holton", role: "Project manager. Documentation, the rubric, the scorer." },
  { name: "Jaiden Searle", role: "Discovery and fetching, the change monitor, the web app." },
  { name: "Alex Kimoni", role: "The policy text classifier and the browser extension." },
]

const RULES: [string, string][] = [
  ["Report, don’t judge.", "We describe practices, never motives."],
  ["No quote, no finding.", "Every quote is checked in code against the stored text before it can count."],
  ["The model extracts and the code scores.", "No model ever gives a rating."],
  ["Not disclosed is its own answer.", "Silence is reported, never read as good or bad."],
  ["Never an average.", "One high concern makes a site Extensive; two, or one severe, make it Severe."],
  ["Everything is versioned:", "the rubric, the scorer and the document a rating was made from."],
  ["No accounts.", "Nothing on this site asks who you are."],
]

// How a policy becomes a rating, one line a step (the detail is on /how-we-score).
const BUILT = [
  "We fetch a site’s privacy policy and terms, and keep every version.",
  "A model answers the same questions for each, and must quote the document.",
  "Our code throws out any quote it can’t find word for word.",
  "Published rules turn what’s left into a rating. No model decides one.",
]

// How it grew, from the git history and the release notes. The last stop
// is today's count of rated sites.
const SO_FAR: { when: string; what: string }[] = [
  { when: "Sep 1, 2026", what: "First code: can a model pull the right sentences out of a privacy policy?" },
  { when: "Oct 6", what: "The first published rules for turning answers into a rating." },
  { when: "Oct 27", what: "The browser extension starts showing real ratings." },
  { when: "Nov 2", what: "Anyone can ask for a new site and watch it get read and rated." },
  { when: "Nov 17", what: "Rubric v0.3, the rules every rating uses today." },
  { when: "Nov 21", what: "The extension goes live in the Chrome Web Store." },
  { when: "Dec 3", what: "A page for companies: which of their sentences cost them points." },
]

async function TodayCount() {
  const sites = await ratedSites()
  return sites ? <>{sites.length.toLocaleString("en-US")} sites rated, and counting.</> : <>Still going.</>
}

// How many sites are rated today, from the same list the every-site page
// shows. Nothing when the API can't be reached.
async function SiteCount() {
  const sites = await ratedSites()
  return sites ? <>{sites.length} sites rated · </> : null
}

export default function AboutPage() {
  return (
    <div className="home page about">
      <Thread route={ROUTE} />
      <Masthead current="/about" />
      <main className="page-main" id="main">
        <section className="hero" aria-labelledby="about-h1">
          <div className="page-head">
            <div className="eyebrow mono">About · Imbroglio</div>
            <h1 id="about-h1">An imbroglio is a&nbsp;tangle.</h1>
            <p className="lede">
              Privacy policies are one, written to be agreed to, not understood. We pull them apart one sentence at a
              time.
            </p>
          </div>
          <Knot still />
        </section>

        <div className="body">
          <div className="rail" aria-hidden="true">
            <i data-thread="rail-top" style={{ position: "absolute", left: "50%", top: 0 }} />
            <i data-thread="rail-bottom" style={{ position: "absolute", left: "50%", bottom: 0 }} />
          </div>
          <div>
            <Reach className="chapter">
              <h2 id="start-h">
                <span className="eyebrow mono">01 · Where it started</span>
                A question nobody could answer
              </h2>
              <div className="chapter-body">
                <p>
                  It started in fall 2026 with one question: what am I actually agreeing to?
                </p>
                <ul className="camps">
                  <li>
                    <b>Volunteer ratings</b> are careful and trusted, but have graded a few hundred services in over
                    a decade.
                  </li>
                  <li>
                    <b>AI browser extensions</b> read anything, but publish no method and no accuracy figure.
                  </li>
                </ul>
                <p>We wanted the reach of one and the trust of the other. So, one rule above all:</p>
                <p className="vow">
                  No finding without the exact sentence that supports it, checked in code against the document itself.
                </p>
              </div>
            </Reach>

            <Reach className="chapter">
              <h2 id="what-h">
                <span className="eyebrow mono">02 · What we built</span>
                A nutrition label for the fine&nbsp;print
              </h2>
              <div className="chapter-body">
                <ol className="rules">
                  {BUILT.map((line, i) => (
                    <li key={line}>
                      <span className="n mono">{String(i + 1).padStart(2, "0")}</span>
                      <span>{line}</span>
                    </li>
                  ))}
                </ol>
                <p>Free, here and in the browser extension. Where a document is silent, we say so.</p>
                <p className="note mono">
                  <Suspense fallback={null}>
                    <SiteCount />
                  </Suspense>
                  measured {FIGURES.measured} on rubric {FIGURES.rubric}: {FIGURES.quotes.toLocaleString("en-US")} quotes
                  cited across {FIGURES.sites} sites · {FIGURES.found}% found word for word ·{" "}
                  <Link href="/how-we-score">how we score →</Link>
                </p>
              </div>
            </Reach>

            <Reach className="chapter">
              <h2 id="sofar-h">
                <span className="eyebrow mono">03 · So far</span>
                From one test to a site you can use
              </h2>
              <div className="chapter-body wide">
                <ol className="timeline">
                  {SO_FAR.map((t) => (
                    <li key={t.when}>
                      <span className="when mono">{t.when}</span>
                      <span>{t.what}</span>
                    </li>
                  ))}
                  <li className="today">
                    <span className="when mono">Today</span>
                    <span>
                      <Suspense fallback={<>Still going.</>}>
                        <TodayCount />
                      </Suspense>
                    </span>
                  </li>
                </ol>
              </div>
            </Reach>

            <Chapter id="team" eyebrow="04 · The team" title="The people behind it" wide>
              <p>We met as computer science students at MSU Denver. Everyone writes code.</p>
              <ul className="people">
                {TEAM.map((p) => (
                  <Reach as="li" key={p.name}>
                    <span className="name">{p.name}</span>
                    <span className="role">{p.role}</span>
                  </Reach>
                ))}
              </ul>
            </Chapter>

            <Reach className="chapter">
              <h2 id="principles-h">
                <span className="eyebrow mono">05 · How we work</span>
                The rules we don’t break
              </h2>
              <div className="chapter-body wide">
                <ol className="rules">
                  {RULES.map(([lead, rest], i) => (
                    <li key={lead}>
                      <span className="n mono">{String(i + 1).padStart(2, "0")}</span>
                      <span>
                        <b>{lead}</b> {rest}
                      </span>
                    </li>
                  ))}
                </ol>
                <p style={{ marginTop: 22 }}>
                  Something wrong? <Link href="/report">Tell us</Link>. A person rereads it against the document, and a
                  quote that doesn’t hold up is withdrawn.
                </p>
              </div>
            </Reach>

            <section className="close" aria-labelledby="close-h">
              <h2 id="close-h" className="serif">
                Pull another thread.
              </h2>
              <form action="/search" className="search" role="search">
                <label className="sr-only" htmlFor="q-about">
                  Search a site or service
                </label>
                <input id="q-about" name="q" placeholder="Search a site or service" autoComplete="off" />
                <button type="submit" aria-label="Search">
                  ↵
                </button>
                <i data-thread="close-l" style={{ position: "absolute", left: 0, bottom: 0 }} />
                <i data-thread="close-r" style={{ position: "absolute", right: 0, bottom: 0 }} />
              </form>
            </section>
          </div>
        </div>
      </main>
      <BottomBar />
    </div>
  )
}
