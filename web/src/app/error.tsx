"use client" // error boundaries must be client components

import { useEffect } from "react"
import Link from "next/link"
import { BottomBar, Masthead } from "@/components/home/chrome"
import "@/components/home/home.css"
import "@/components/home/pages.css"
import "@/components/home/about.css"
import "@/components/home/notfound.css"

// What a visitor sees when a page throws while it loads, in place of Next's
// plain default. The 404 page's layout, with a thread cut in two. The
// error's text never reaches the page: in production a server error arrives
// as a generic message anyway, and only its digest (a hash that matches the
// server log) is shown, so a report can point at the right log line.
export default function ErrorPage({ error, retry }: { error: unknown; retry: () => void }) {
  useEffect(() => {
    console.error(error)
  }, [error])

  const digest = error instanceof Error && "digest" in error ? String(error.digest ?? "") : ""

  return (
    <div className="home page about notfound">
      <title>Something went wrong · Imbroglio</title>
      <Masthead />
      <main className="page-main" id="main">
        <section className="hero" aria-labelledby="err-h1">
          <div className="page-head">
            <div className="eyebrow mono">Error · Something broke</div>
            <h1 id="err-h1">The thread snapped.</h1>
            <p className="lede">
              Something went wrong on our side while this page loaded. It’s usually brief, so try again.
            </p>
            <button type="button" className="get-ext-button err-retry" onClick={() => retry()}>
              Try again
            </button>
            <ul className="nf-links">
              <li>
                <Link href="/">Back to the front page</Link>
              </li>
              <li>
                <Link href="/sites">Every site we’ve rated</Link>
              </li>
              <li>
                <Link href="/report">Tell us if it keeps happening</Link>
              </li>
            </ul>
            {digest && <p className="err-ref mono">Reference {digest}</p>}
          </div>
          <svg className="loose" viewBox="0 0 360 300" role="img" aria-label="A pink thread cut in two">
            <path
              d="M10 60 C 80 20, 130 110, 90 150 S 60 240, 136 226"
              fill="none"
              stroke="var(--pink)"
              strokeWidth="3"
              strokeLinecap="round"
            />
            <path
              d="M136 226 q 9 -3 14 -13 M136 226 q 11 1 19 8 M136 226 q 5 7 5 17"
              fill="none"
              stroke="var(--pink)"
              strokeWidth="2"
              strokeLinecap="round"
            />
            <path
              d="M214 194 C 250 176, 250 110, 222 90 S 212 40, 272 50 S 340 120, 330 180"
              fill="none"
              stroke="var(--pink)"
              strokeWidth="3"
              strokeLinecap="round"
            />
            <path
              d="M214 194 q -9 -5 -13 -16 M214 194 q -11 -1 -19 5 M214 194 q -5 7 -4 17"
              fill="none"
              stroke="var(--pink)"
              strokeWidth="2"
              strokeLinecap="round"
            />
            <circle cx="10" cy="60" r="5" fill="var(--pin)" />
            <text x="128" y="272" className="serif">
              snapped here
            </text>
          </svg>
        </section>
      </main>
      <BottomBar />
    </div>
  )
}
