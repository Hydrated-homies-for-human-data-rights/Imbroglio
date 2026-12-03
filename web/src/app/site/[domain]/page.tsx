import type { Metadata } from "next"
import { notFound } from "next/navigation"
import { Suspense, cache } from "react"
import Report from "@/components/Report"
import RequestForm from "@/components/RequestForm"
import RequestProgress from "@/components/RequestProgress"
import SiteFrame from "@/components/report/SiteFrame"
import { ApiError, getSite, type Site } from "@/lib/api"
import { scoreBands } from "@/lib/bands"
import { FALLBACK_MESSAGE, linkCanHelp, nextStep } from "@/lib/failure"
import { cleanDomain, shortDate } from "@/lib/format"

// One fetch per request, shared by the page and its metadata.
const loadSite = cache(getSite)

const TIER_WORD: Record<string, string> = {
  SEVERE: "Severe", EXTENSIVE: "Extensive", MODERATE: "Moderate", LIMITED: "Limited",
  NOT_DISCLOSED: "Not disclosed", UNCLEAR: "Unclear",
}

// The title and description a shared link shows, next to the preview image
// (opengraph-image.tsx): the rating and score, and what took points off.
function describe(site: Site | null, domain: string): { title: string; description: string } {
  const card = site?.scorecard
  if (!card) {
    return {
      title: `${domain} privacy report · Imbroglio`,
      description: `What ${domain}’s privacy policy and terms let it do with your data, with the quotes behind every rating.`,
    }
  }
  const rating = `${TIER_WORD[card.headline] ?? card.headline}${card.score ? `, ${card.score.value}/100` : ""}`
  // "User data ... AI models" reads mid-sentence as "user data ... AI models"
  const flags = card.score?.deductions.slice(0, 2).map((d) => {
    const text = (d.plain ?? d.meaning).replace(/\.$/, "")
    return text.charAt(0).toLowerCase() + text.slice(1)
  }) ?? []
  return {
    title: `${domain}: ${rating} · Imbroglio`,
    description: flags.length
      ? `${domain} is rated ${rating}. Points off: ${flags.join("; ")}. Every finding quotes its own policy.`
      : `${domain} is rated ${rating}. Every finding quotes its own policy, checked word for word.`,
  }
}

// The address in the URL, cleaned the way the API cleans it, so the title,
// preview and page never echo arbitrary text from a link. Anything that
// isn't a domain is a 404.
async function domainOf(params: PageProps<"/site/[domain]">["params"]): Promise<string> {
  let raw: string
  try {
    raw = decodeURIComponent((await params).domain)
  } catch {
    notFound()
  }
  return cleanDomain(raw) ?? notFound()
}

// A site we know nothing about has no page: a real 404 (not-found.tsx here
// offers to analyze it), so search engines never index an empty report.
// Checked in the metadata too, which crawlers get before the page streams.
const isUnknown = (site: Site | null) => site?.state === "unknown"

export async function generateMetadata({ params }: PageProps<"/site/[domain]">): Promise<Metadata> {
  const domain = await domainOf(params)
  const site = await loadSite(domain).catch(() => null)
  if (isUnknown(site)) notFound()
  const { title, description } = describe(site, domain)
  const url = `/site/${encodeURIComponent(domain)}`
  return { title, description, alternates: { canonical: url }, openGraph: { title, description, url } }
}

// The states before there is a report (being read, no policy found, stored
// but not rated, not read yet), laid out like the report's own head: a mono
// label, the site as the title, one or two short lines, then what you can do.
function State({
  label,
  title,
  lede,
  children,
}: {
  label: string
  title: string
  lede?: React.ReactNode
  children?: React.ReactNode
}) {
  return (
    <main id="main" className="rep rep-state">
      <p className="lbl mono">{label}</p>
      <h1>{title}</h1>
      {lede && <p className="state-lede">{lede}</p>}
      {children}
    </main>
  )
}

async function SiteContent({ params }: { params: PageProps<"/site/[domain]">["params"] }) {
  const domain = await domainOf(params)
  let site
  try {
    site = await loadSite(domain)
  } catch (e) {
    // the API refuses it as a website address: there is no such page
    if (e instanceof ApiError && e.status === 400) notFound()
    return (
      <State
        label="Privacy report"
        title={domain}
        lede="The analysis service is unavailable right now. Try again in a minute."
      />
    )
  }
  if (site.scorecard) return <Report site={site} bands={await scoreBands()} />
  if (isUnknown(site)) notFound()

  if (site.state === "queued" || site.state === "analyzing") {
    // The progress box polls the request and refreshes this page when the
    // report is ready, so the reader never has to reload by hand.
    return (
      <State
        label="Privacy report · reading now"
        title={site.domain}
        lede="We’re reading its privacy policy and terms now."
      >
        <div className="state-wait" aria-hidden="true">
          <i />
        </div>
        {site.pending_request ? (
          <RequestProgress id={site.pending_request.id} domain={site.domain} />
        ) : (
          <p className="note">Reload this page to check.</p>
        )}
      </State>
    )
  }
  if (site.state === "no_policy_found") {
    // Nothing re-queues a site by itself: after recheck_after, a new request
    // crawls it again instead of answering from the last try.
    const failure = site.failure
    return (
      <State label="Privacy report · no policy found" title={site.domain} lede={failure?.message ?? FALLBACK_MESSAGE}>
        <p className="state-next">
          {nextStep(failure?.reason)}
          {site.recheck_after
            ? ` You can ask us to look again after ${shortDate(site.recheck_after)}.`
            : " It’s been a while since we tried, so you can ask us to look again now."}
        </p>
        {failure && failure.tried.length > 0 && (
          <div className="state-tried">
            <p className="lbl mono">What we tried</p>
            <ul>
              {failure.tried.map((line) => (
                <li key={line}>{line}</li>
              ))}
            </ul>
          </div>
        )}
        {!site.recheck_after ? (
          <div className="state-ask">
            <p>Ask us to look again, or paste a link to its policy.</p>
            <RequestForm initial={site.domain} />
          </div>
        ) : (
          linkCanHelp(failure?.reason) && (
            <div className="state-ask">
              <p>If you know where its policy is, paste the link.</p>
              <RequestForm site={site.domain} />
            </div>
          )
        )}
      </State>
    )
  }
  if (site.state === "ready") {
    // Stored but not rated yet: ratings are added in batches, so don't say a
    // report is on its way.
    const names = site.documents.map((d) => (d.type === "privacy" ? "privacy policy" : "terms of service"))
    const notYet = names.length === 1 ? "it hasn’t" : "they haven’t"
    return (
      <State
        label="Privacy report · not rated yet"
        title={site.domain}
        lede={`We have its ${names.join(" and ")}, but ${notYet} been rated yet.`}
      >
        <ul className="state-docs">
          {site.documents.map((d) => (
            <li key={d.type}>
              <a href={d.url} target="_blank" rel="noopener noreferrer">
                Read the {d.type === "privacy" ? "privacy policy" : "terms of service"} ↗
              </a>
            </li>
          ))}
        </ul>
      </State>
    )
  }
  // no state the API reports today lands here; kept for one it adds later
  return (
    <State label="Privacy report" title={site.domain} lede="We haven’t read this site yet.">
      <div className="state-ask">
        <RequestForm initial={site.domain} />
      </div>
    </State>
  )
}

export default function SitePage({ params }: PageProps<"/site/[domain]">) {
  return (
    <SiteFrame>
      <Suspense fallback={<State label="Privacy report" title="Loading…" />}>
        <SiteContent params={params} />
      </Suspense>
    </SiteFrame>
  )
}
