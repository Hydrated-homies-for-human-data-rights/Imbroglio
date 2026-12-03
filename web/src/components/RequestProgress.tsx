"use client"

import Link from "next/link"
import { usePathname, useRouter } from "next/navigation"
import { useEffect, useState } from "react"
import type { AnalysisRequest, Failure } from "@/lib/api"
import { FALLBACK_MESSAGE } from "@/lib/failure"

// Follows one analysis request while it is queued or running: polls the
// status route every couple of seconds and shows which step the worker is
// on. The worker's own log lines are technical, so they are folded into
// four steps and the latest line is shown underneath as detail. When the
// job finishes, the report opens by itself: in place when this is already the
// site's page, otherwise by going to it. The steps are knots on a pink thread
// (styles in home/home.css, .req-*).

const STEPS = ["Finding the documents", "Storing them", "Reading them with the model", "Rating"] as const

// Which step a progress line belongs to, by how the pipeline words them.
function stepOf(line: string): number {
  if (/^analysis: .*verified findings/.test(line)) return 3
  if (/^analysis:/.test(line)) return 2
  if (/version stored|unchanged|changed/.test(line)) return 1
  return 0
}

const POLL_MS = 2000
const SLOW_POLL_MS = 5000
const SLOW_AFTER_MS = 120_000
const GIVE_UP_MS = 15 * 60_000

type View =
  | { kind: "loading" }
  | { kind: "queued"; ahead: number }
  | { kind: "running"; step: number; line: string | null }
  | { kind: "done"; found: boolean; failure: Failure | null }
  | { kind: "failed"; failure: Failure | null }
  | { kind: "lost" }
  | { kind: "slow" }

function viewOf(r: AnalysisRequest): View {
  if (r.status === "queued") return { kind: "queued", ahead: r.queue_ahead }
  if (r.status === "running") {
    const lines = r.progress ?? []
    const step = lines.reduce((s, l) => Math.max(s, stepOf(l)), 0)
    return { kind: "running", step, line: lines.length ? lines[lines.length - 1] : null }
  }
  if (r.status === "done") {
    const docs = r.result?.documents ?? []
    return { kind: "done", found: docs.some((d) => d.found), failure: r.failure ?? null }
  }
  return { kind: "failed", failure: r.failure ?? null }
}

export default function RequestProgress({ id, domain }: { id: string; domain: string }) {
  const router = useRouter()
  const pathname = usePathname()
  const reportPath = `/site/${encodeURIComponent(domain)}`
  const onReport = decodeURIComponent(pathname) === `/site/${domain}`
  const [view, setView] = useState<View>({ kind: "loading" })

  useEffect(() => {
    let stopped = false
    let timer: ReturnType<typeof setTimeout> | undefined
    const started = Date.now()

    async function tick() {
      if (stopped) return
      let next: View
      try {
        const res = await fetch(`/api/v1/requests/${encodeURIComponent(id)}`, { cache: "no-store" })
        if (res.status === 404) next = { kind: "lost" }
        else if (!res.ok) next = view.kind === "loading" ? { kind: "loading" } : view
        else next = viewOf((await res.json()) as AnalysisRequest)
      } catch {
        next = view.kind === "loading" ? { kind: "loading" } : view
      }
      if (stopped) return
      setView(next)
      const active = next.kind === "loading" || next.kind === "queued" || next.kind === "running"
      // Open the report: refresh this page if it is the report's, or go to it
      // when something was found (otherwise the message below says so).
      if (next.kind === "done" && onReport) router.refresh()
      else if (next.kind === "done" && next.found) router.push(reportPath)
      if (!active) return
      // Stop polling after a while, and say so rather than freezing on the
      // last step. The site page shows the result whenever it lands.
      if (Date.now() - started > GIVE_UP_MS) {
        setView({ kind: "slow" })
        return
      }
      timer = setTimeout(tick, Date.now() - started > SLOW_AFTER_MS ? SLOW_POLL_MS : POLL_MS)
    }
    tick()
    return () => {
      stopped = true
      if (timer) clearTimeout(timer)
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [id, onReport])

  // One status line for screen readers that stays put while the box below
  // changes, so each step is announced once and the worker's technical log
  // lines are never read out.
  const said =
    view.kind === "queued"
      ? view.ahead > 0
        ? `Queued: ${view.ahead} ${view.ahead === 1 ? "site" : "sites"} ahead of ${domain}.`
        : `Queued: ${domain} is next.`
      : view.kind === "running"
        ? `Analyzing ${domain}: ${STEPS[view.step]}, step ${view.step + 1} of ${STEPS.length}.`
        : view.kind === "done"
          ? view.found
            ? "Done. Opening the report."
            : (view.failure?.message ?? FALLBACK_MESSAGE)
          : view.kind === "failed"
            ? (view.failure?.message ?? `Something went wrong on our side while we were reading ${domain}.`)
            : view.kind === "lost"
              ? "We lost track of this request."
              : view.kind === "slow"
                ? "This is taking longer than usual. Check back later."
                : ""
  return (
    <>
      <p className="sr-only" role="status" aria-live="polite">
        {said}
      </p>
      <ProgressBox view={view} domain={domain} reportPath={reportPath} onReport={onReport} />
    </>
  )
}

function ProgressBox({
  view,
  domain,
  reportPath,
  onReport,
}: {
  view: View
  domain: string
  reportPath: string
  onReport: boolean
}) {
  const report = <Link href={reportPath}>See the report</Link>

  if (view.kind === "lost") {
    return <p className="req-note">We lost track of this request. {report} to check on {domain}.</p>
  }
  if (view.kind === "slow") {
    return (
      <p className="req-note">
        This is taking longer than usual. Check back later; the site page will update.
        {!onReport && (
          <>
            {" "}
            <Link href={reportPath}>
              Go to the {domain} page
            </Link>
            .
          </>
        )}
      </p>
    )
  }
  if (view.kind === "failed") {
    return (
      <div className="req-box bad">
        {view.failure?.message ?? `Something went wrong on our side while we were reading ${domain}.`} You can
        request it again in a few minutes.
      </div>
    )
  }
  if (view.kind === "done") {
    return (
      <div className="req-box ok">
        {view.found ? (
          <>
            Done. Opening the report… <span className="req-aside">({report} if it doesn’t open)</span>
          </>
        ) : (
          <>
            {view.failure?.message ?? FALLBACK_MESSAGE}{" "}
            {onReport ? (
              "Loading what we tried…"
            ) : (
              <Link href={reportPath}>
                See what we tried and what you can do
              </Link>
            )}
          </>
        )}
      </div>
    )
  }

  const step = view.kind === "running" ? view.step : -1
  return (
    <div className="req-box">
      <p className="req-head">
        {view.kind === "queued"
          ? view.ahead > 0
            ? `Queued: ${view.ahead} ${view.ahead === 1 ? "site" : "sites"} ahead of ${domain}.`
            : `Queued: ${domain} is next.`
          : view.kind === "running"
            ? `Analyzing ${domain}. Most sites take one to three minutes.`
            : `Checking on ${domain}…`}
      </p>
      <ol className="req-steps">
        {STEPS.map((label, i) => {
          const state = i < step ? "done" : i === step ? "now" : "todo"
          return (
            <li key={label} data-state={state}>
              <span aria-hidden="true" className="knot" />
              {label}
              {state === "done" && <span className="sr-only"> (done)</span>}
            </li>
          )
        })}
      </ol>
      {view.kind === "running" && view.line && (
        <p className="req-line" title={view.line}>
          {view.line}
        </p>
      )}
    </div>
  )
}
