import type { Metadata } from "next"
import Link from "next/link"
import { Suspense } from "react"
import { BottomBar, Masthead } from "@/components/home/chrome"
import ScoreThread from "@/components/improve/ScoreThread"
import "@/components/home/home.css"
import "@/components/report/report-page.css"
import { getRubric, getSite } from "@/lib/api"
import { improvePlan } from "@/lib/improve"

export const metadata: Metadata = {
  title: "For companies · Imbroglio",
  description:
    "See your privacy policy the way your users do: the sentences that cost your site points, and what the rating would be if they said something else.",
  alternates: { canonical: "/companies" },
}

const EXAMPLE = "facebook.com"

// A real site's thread from where it is to where every change would take
// it, so the page shows what a company gets before it looks itself up.
async function Example() {
  const loaded = await Promise.all([getSite(EXAMPLE), getRubric()]).catch(() => null)
  if (!loaded) return null
  const [site, rubric] = loaded
  const card = site.scorecard
  if (!card?.score) return null
  const plan = improvePlan(rubric, card)
  if (!plan.legs.length) return null
  return (
      <section className="imp-now co-example" aria-label={`Example: ${EXAMPLE}`}>
        <div>
          <p className="lbl mono">Example</p>
          <p className="co-ex-site">{EXAMPLE}</p>
          <p className="imp-q">
            {plan.fixes.length} sentence{plan.fixes.length === 1 ? "" : "s"} cost it {100 - card.score.value} points.
          </p>
          <Link className="imp-src" href={`/site/${EXAMPLE}/improve`}>
            See its page →
          </Link>
        </div>
        <div>
          <ScoreThread now={card.score.value} tier={card.headline} legs={plan.legs} bands={rubric.scoring?.bands ?? {}} />
        </div>
      </section>
  )
}

async function BadInput({ searchParams }: { searchParams: PageProps<"/companies">["searchParams"] }) {
  const bad = (await searchParams).bad
  return bad ? (
    <p className="co-bad" role="alert">
      That doesn’t look like a website address. Try something like example.com.
    </p>
  ) : null
}

export default function CompaniesPage({ searchParams }: PageProps<"/companies">) {
  return (
    <div className="home site-frame">
      <Masthead />
      <main id="main" className="rep imp co">
        <p className="lbl mono">For companies</p>
        <h1>See your policy the way your users do.</h1>
        <p className="imp-lede">
          Every rating quotes the sentences behind it. Look up your site to see which ones cost points, and what would
          change them.
        </p>

        <form className="co-form try-box" action="/companies/go" method="get" role="search">
          <label htmlFor="co-site">Your site</label>
          <div className="try-row">
            <input
              id="co-site"
              name="site"
              type="text"
              inputMode="url"
              autoComplete="off"
              spellCheck={false}
              placeholder="yourcompany.com"
              maxLength={253}
              required
            />
            <button type="submit">Show me</button>
          </div>
          <Suspense fallback={null}>
            <BadInput searchParams={searchParams} />
          </Suspense>
        </form>

        <Suspense fallback={null}>
          <Example />
        </Suspense>

        <section className="imp-sec" aria-labelledby="co-what">
          <h2 id="co-what">What you’ll see</h2>
          <ol className="imp-rules">
            <li>
              <span className="mono">01</span>
              <p>
                <b>The sentences that cost points.</b> Quoted from your own privacy policy and terms, with what readers
                see for each.
              </p>
            </li>
            <li>
              <span className="mono">02</span>
              <p>
                <b>What a different answer would score.</b> Worked out by the same published rules as the rating.
              </p>
            </li>
            <li>
              <span className="mono">03</span>
              <p>
                <b>The questions your documents skip.</b> A site that leaves the key ones unanswered can’t be rated at
                all.
              </p>
            </li>
          </ol>
          <p className="note">
            Free, and no account. We rate what the documents say, not what a company intends, and nobody can pay to
            change a rating. <Link href="/how-we-score">How we score</Link>
          </p>
        </section>
      </main>
      <BottomBar />
    </div>
  )
}
