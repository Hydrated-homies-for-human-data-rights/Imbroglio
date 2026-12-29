import Link from "next/link"
import Wordmark from "@/components/Wordmark"
import type { Tier } from "@/lib/api"
import { TIER_WORD } from "./data"

// The pink bars and the wordmark shared by the front page and the editorial
// pages (how we score, what you can do, about, report a problem). The report,
// search and history screens keep the UX team's Header and Footer.

// the one wordmark (components/Wordmark.tsx), also exported from here
export { Wordmark }

export function Verdict({ tier, big = false, score }: { tier: Tier; big?: boolean; score?: number | null }) {
  return (
    <span className={`verdict t-${tier}${big ? " big" : ""}`}>
      <i className="mark" aria-hidden="true" />
      {TIER_WORD[tier]}
      {score != null && (
        <span className="score">
          <span className="sep" aria-hidden="true">·</span>
          {score}
          <small>/100</small>
        </span>
      )}
    </span>
  )
}

const NAV = [
  { href: "/how-we-score", label: "How we score" },
  { href: "/learn", label: "What you can do" },
  { href: "/sites", label: "Every site" },
  { href: "/changes", label: "What changed" },
  { href: "/research", label: "The research" },
  { href: "/about", label: "About" },
]

// `current` is the page itself; `section` marks the link a page sits under
// (a site's report is part of Every site) without claiming to be that page.
function NavLinks({ current, section }: { current?: string; section?: string }) {
  return NAV.map((n) => (
    <Link
      key={n.href}
      href={n.href}
      aria-current={n.href === current ? "page" : n.href === section ? "true" : undefined}
    >
      {n.label}
    </Link>
  ))
}

// The skip link is the first thing a keyboard reaches on every page; each
// page's <main> carries id="main".
export function SkipLink() {
  return (
    <a className="skip-link" href="#main">
      Skip to content
    </a>
  )
}

// `search` puts a search box in the bar, between the wordmark and the
// links (the search page keeps its query there).
export function Masthead({
  current,
  section,
  search,
}: {
  current?: string
  section?: string
  search?: React.ReactNode
}) {
  return (
    <>
    <SkipLink />
    <header className="masthead">
      <div className="masthead-inner">
        <Wordmark />
        {search}
        <nav aria-label="Primary" className="nav-main">
          <NavLinks current={current} section={section} />
        </nav>
        {/* On phones the links sit behind a Menu button instead (the row
            above is hidden there). A <details> opens without any script. */}
        <details className="nav-menu">
          <summary>
            Menu
            <svg className="i-open" viewBox="0 0 20 20" aria-hidden="true">
              <path d="M3 6h14M3 10h14M3 14h14" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" />
            </svg>
            <svg className="i-close" viewBox="0 0 20 20" aria-hidden="true">
              <path d="M5 5l10 10M15 5L5 15" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" />
            </svg>
          </summary>
          <nav aria-label="Primary">
            <NavLinks current={current} section={section} />
          </nav>
        </details>
      </div>
    </header>
    </>
  )
}

export function BottomBar() {
  return (
    <footer className="bottombar">
      <div className="bottombar-inner">
        <div>
          <Wordmark />
        </div>
        <div>
          <p>
            Imbroglio ratings come from automated analysis of each site’s own privacy policy and terms of service.
            Every quote is checked word for word against the stored document. Ratings describe what the documents
            say, not a company’s intentions, and are not legal advice.
          </p>
          <div className="links">
            <Link href="/how-we-score">How we score</Link>
            <Link href="/learn">What you can do</Link>
            <Link href="/sites">Every site</Link>
            <Link href="/changes">What changed</Link>
            <Link href="/research">The research</Link>
            <Link href="/extension">Extension</Link>
            <Link href="/companies">For companies</Link>
            <Link href="/about">About</Link>
            <Link href="/privacy">Privacy</Link>
            <Link href="/report">Report a problem</Link>
          </div>
        </div>
      </div>
    </footer>
  )
}
