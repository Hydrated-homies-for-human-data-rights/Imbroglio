import type { Metadata } from "next"
import { connection } from "next/server"
import Link from "next/link"
import { Suspense } from "react"
import ChangeList from "@/components/changes/ChangeList"
import Marked from "@/components/changes/Marked"
import RatingMove from "@/components/changes/RatingMove"
import { QUOTED } from "@/components/changes/quoted"
import { BottomBar, Masthead } from "@/components/home/chrome"
import { showable } from "@/components/home/data"
import { getChanges, type PolicyChange } from "@/lib/api"
import "@/components/home/home.css"
import "@/components/home/pages.css"
import "@/components/changes/changes.css"

export const metadata: Metadata = {
  title: "What changed · Imbroglio",
  description: "Privacy policies and terms that changed since we first read them, with the old and new wording side by side.",
  alternates: { canonical: "/changes" },
}

const day = (iso: string) =>
  new Date(iso).toLocaleDateString("en-US", { month: "long", day: "numeric", year: "numeric", timeZone: "UTC" })

const LEAD_DAYS = 30
const OURS = "imbroglio.io" // our own policy is rated too, but it isn’t news

// The change that opens the page: the heaviest one of the last month whose
// new wording lowered a rating, or the heaviest one there is.
function leadOf(changes: PolicyChange[]): PolicyChange | undefined {
  const newest = Math.max(...changes.map((c) => Date.parse(c.found_at)))
  const recent = changes.filter((c) => newest - Date.parse(c.found_at) < LEAD_DAYS * 86_400_000)
  const worse = recent.filter((c) => c.rating && c.rating.now.score < c.rating.was.score)
  return (worse.length ? worse : recent).sort((a, b) => b.weight - a.weight)[0]
}

async function Body() {
  await connection()
  let data
  try {
    data = await getChanges()
  } catch {
    return (
      <>
        <h1>What changed</h1>
        <p className="note">The list is unavailable right now. Try again in a minute.</p>
      </>
    )
  }
  const changes = data.changes.filter((c) => c.domains.every((d) => showable(d) && d !== OURS))
  if (!changes.length || !data.since) {
    return (
      <>
        <h1>What changed</h1>
        <p className="note">No policy we keep a copy of has changed yet. We go back and check.</p>
      </>
    )
  }
  const lead = leadOf(changes)
  const sites = new Set(changes.flatMap((c) => c.domains)).size
  return (
    <>
      <header className="chg-head">
        <h1>{sites} sites changed their policies.</h1>
        <p>
          We go back to the policies we’ve rated and compare each one with the copy we kept. These are the sentences that
          changed since {day(data.since)}. <del>Struck words</del> are gone and <ins>underlined words</ins> are new.
        </p>
      </header>
      {lead && (
        <section className="chg-lead" aria-label={`The biggest recent change: ${lead.domains[0]}`}>
          <div className="chg-lead-who">
            <h2>
              <Link href={`/site/${encodeURIComponent(lead.domains[0])}/history`}>{lead.domains.join(" and ")}</Link>
            </h2>
            <p>
              {lead.type === "privacy" ? "Privacy policy" : "Terms of service"}
              <br />
              Found {day(lead.found_at)}
            </p>
            {lead.rating && <RatingMove rating={lead.rating} />}
          </div>
          <div>
            <blockquote className="serif">
              <Marked edit={lead.edits[0]} />
            </blockquote>
            {lead.sentences > 1 && (
              <Link className="chg-more" href={`/site/${encodeURIComponent(lead.domains[0])}/history`}>
                {lead.sentences - 1} more sentence{lead.sentences === 2 ? "" : "s"} changed
              </Link>
            )}
          </div>
        </section>
      )}
      {/* the browser gets sentences only for the changes it can quote */}
      <ChangeList
        changes={changes.filter((c) => c !== lead).map((c) => (c.weight >= QUOTED ? c : { ...c, edits: [] }))}
      />
      <section className="chg-how">
        <h2>What we leave out</h2>
        <p>
          A page can look different without its policy changing: a new date, a menu, a page that loaded half way. Of the{" "}
          {data.differed} times a stored document came back different, we list only the ones where whole sentences were
          added, cut or reworded. A date here is the day we found the change, and the site may have made it earlier.
          Everything quoted is the document’s own text. <Link href="/report">Tell us if one looks wrong.</Link>
        </p>
      </section>
    </>
  )
}

export default function ChangesPage() {
  return (
    <div className="home page changes">
      <Masthead current="/changes" />
      <main className="page-main" id="main">
        <Suspense fallback={<h1>What changed</h1>}>
          <Body />
        </Suspense>
      </main>
      <BottomBar />
    </div>
  )
}
