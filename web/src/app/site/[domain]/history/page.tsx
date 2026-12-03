import type { Metadata } from "next"
import { notFound } from "next/navigation"
import Link from "next/link"
import { Suspense, cache } from "react"
import SiteFrame from "@/components/report/SiteFrame"
import { getSite } from "@/lib/api"
import { cleanDomain, shortDate } from "@/lib/format"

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

// A timeline of what each change said needs a per-change API (which rating
// moved, before/after quotes) that doesn't exist yet. Until it does, this page
// says plainly what we keep.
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
  const changes = site.documents.reduce((n, d) => n + d.changes_detected, 0)
  return (
    <>
      <p className="lbl mono">Change history</p>
      <h1>How {domain}’s documents changed</h1>
      <p className="hist-lede">
        {changes === 0
          ? "No changes yet. We keep checking."
          : `${changes} change${changes === 1 ? "" : "s"} so far. We keep checking.`}
      </p>
      <ul className="hist">
        {site.documents.map((d) => (
          <li key={d.type}>
            <div>
              <h2>{d.type === "privacy" ? "Privacy policy" : "Terms of service"}</h2>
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
                {d.changes_detected > 0 &&
                  `, ${d.changes_detected} change${d.changes_detected === 1 ? "" : "s"}`}
              </p>
              <a href={d.url} target="_blank" rel="noopener noreferrer">
                Read the current one<span aria-hidden="true"> ↗</span>
                <span className="sr-only"> (on {domain}, opens in a new tab)</span>
              </a>
            </div>
          </li>
        ))}
      </ul>
      <p className="note">A timeline of what each change said is coming. For now we show what we keep.</p>
      <nav className="rep-more" aria-label="More about this site">
        <Link href={report}>Back to the {domain} report →</Link>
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
