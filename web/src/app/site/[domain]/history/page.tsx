import type { Metadata } from "next"
import { notFound } from "next/navigation"
import Link from "next/link"
import { Suspense, cache } from "react"
import SiteFrame from "@/components/report/SiteFrame"
import Marked from "@/components/changes/Marked"
import RatingMove from "@/components/changes/RatingMove"
import { getSite, getSiteChanges, type PolicyChange } from "@/lib/api"
import { cleanDomain, shortDate } from "@/lib/format"
import "@/components/changes/changes.css"

// One fetch per request, shared by the page and its metadata.
const loadSite = cache(getSite)

// The address in the URL, cleaned the way the API cleans it, so the page
// never echoes arbitrary text from a link. Anything that isn't a domain is
// a 404 (site/[domain]/not-found.tsx).
async function domainOf(params: PageProps<"/site/[domain]/history">["params"]): Promise<string> {
  let raw: string
  try {
    raw = decodeURIComponent((await params).domain)
  } catch {
    notFound()
  }
  return cleanDomain(raw) ?? notFound()
}

export async function generateMetadata({ params }: PageProps<"/site/[domain]/history">): Promise<Metadata> {
  const domain = await domainOf(params)
  // nothing stored: no page (checked here too, which crawlers get first)
  const site = await loadSite(domain).catch(() => null)
  if (site && !site.documents.length) notFound()
  return {
    title: `${domain} change history · Imbroglio`,
    description: `Every version of ${domain}’s privacy policy and terms we have stored, and when we last checked them.`,
    alternates: { canonical: `/site/${encodeURIComponent(domain)}/history` },
  }
}

const FIRST = 4 // sentences shown before "Show more"

const longDate = (iso: string) =>
  new Date(iso).toLocaleDateString("en-US", { month: "long", day: "numeric", year: "numeric", timeZone: "UTC" })

function Edits({ edits }: { edits: PolicyChange["edits"] }) {
  return (
    <ul className="tl-edits serif">
      {edits.map((e, i) => (
        <li key={i}>
          <Marked edit={e} />
        </li>
      ))}
    </ul>
  )
}

function Change({ c }: { c: PolicyChange }) {
  const more = c.edits.slice(FIRST)
  const left = c.sentences - c.edits.length
  const answers = c.answers.filter((a) => a.was && a.now)
  return (
    <li>
      <h2>{longDate(c.found_at)}</h2>
      <p className="tl-what">
        {c.type === "privacy" ? "Privacy policy" : "Terms of service"}, {c.sentences} sentence{c.sentences === 1 ? "" : "s"} changed
      </p>
      {c.rating && <RatingMove rating={c.rating} />}
      {answers.length > 0 && (
        <ul className="tl-ans">
          {answers.map((a) => (
            <li key={a.question}>
              <b>{a.question}</b>
              <del>{a.was}</del> <ins>{a.now}</ins>
            </li>
          ))}
        </ul>
      )}
      <Edits edits={c.edits.slice(0, FIRST)} />
      {more.length > 0 && (
        <details>
          <summary>
            Show {more.length} more sentence{more.length === 1 ? "" : "s"}
          </summary>
          <Edits edits={more} />
          {left > 0 && (
            <p className="tl-left">
              And {left} smaller one{left === 1 ? "" : "s"}. <a href={c.url} target="_blank" rel="noopener noreferrer">Read the whole document<span aria-hidden="true"> ↗</span><span className="sr-only"> (opens in a new tab)</span></a>
            </p>
          )}
        </details>
      )}
    </li>
  )
}

async function History({ params }: { params: PageProps<"/site/[domain]/history">["params"] }) {
  const domain = await domainOf(params)
  const report = `/site/${encodeURIComponent(domain)}`
  let site
  try {
    site = await loadSite(domain)
  } catch {
    return (
      <>
        <h1>How {domain}’s documents changed</h1>
        <p className="note">The analysis service is unavailable right now. Try again in a minute.</p>
      </>
    )
  }
  // nothing stored: there is no history page for it
  if (!site.documents.length) notFound()
  // the page still stands without them: it says what we keep
  const changes = await getSiteChanges(domain).then((r) => r.changes, () => null)
  return (
    <>
      <h1>How {domain}’s documents changed</h1>
      <p className="hist-lede">
        {changes === null
          ? "The list of changes is unavailable right now. Try again in a minute."
          : changes.length === 0
            ? "Nothing they say has changed since we first read them. We keep checking."
            : "Every change we’ve found, newest first. Struck words are gone and underlined words are new."}
      </p>
      {changes && changes.length > 0 && (
        <ol className="tl">
          {changes.map((c) => (
            <Change key={c.id} c={c} />
          ))}
        </ol>
      )}
      <h2 className="kept-h">The copies we keep</h2>
      <ul className="hist">
        {site.documents.map((d) => (
          <li key={d.type}>
            <div>
              <h3>{d.type === "privacy" ? "Privacy policy" : "Terms of service"}</h3>
              {/* last checked: the newest read of the document at its address,
                  not when the version shown was first stored (fetched_at) */}
              <p className="mono hist-when">last checked {shortDate(d.checked_at ?? d.fetched_at)}</p>
            </div>
            <div>
              {/* one knot per stored version, along the document's thread */}
              <div className="hist-thread" aria-hidden="true">
                {Array.from({ length: Math.min(d.versions_stored, 24) }, (_, i) => (
                  <i key={i} />
                ))}
              </div>
              <p className="hist-count">
                {d.versions_stored} version{d.versions_stored === 1 ? "" : "s"} stored
              </p>
              <a href={d.url} target="_blank" rel="noopener noreferrer">
                Read the current one<span aria-hidden="true"> ↗</span>
                <span className="sr-only"> (on {domain}, opens in a new tab)</span>
              </a>
            </div>
          </li>
        ))}
      </ul>
      <nav className="rep-more" aria-label="More about this site">
        <Link href={report}>Back to the {domain} report →</Link>
        <Link href="/changes">What changed on other sites →</Link>
      </nav>
    </>
  )
}

export default function HistoryPage({ params }: PageProps<"/site/[domain]/history">) {
  return (
    <SiteFrame>
      <main id="main" className="rep">
        <Suspense fallback={<p className="note">Loading…</p>}>
          <History params={params} />
        </Suspense>
      </main>
    </SiteFrame>
  )
}
