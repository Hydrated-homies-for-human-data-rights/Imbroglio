"use client"

import Link from "next/link"
import { useActionState } from "react"
import { submitRequest, type RequestState } from "@/app/actions"
import { FALLBACK_MESSAGE } from "@/lib/failure"
import RequestProgress from "./RequestProgress"

// The "Request analysis" form, on the search page and a site's own page,
// drawn like the front page's search row (styles in home/home.css, .req-*).
// Once a request is queued, the box is followed by its live progress.
//
// On a site's own page, `site` ties the form to that site: the box takes a
// link to its policy, and the link has to be on that site.
//
// Screen readers hear each outcome from one status line that stays on the
// page whatever the form shows, since a live region only speaks when its
// text changes, not when it first appears.
export default function RequestForm({ initial = "", site }: { initial?: string; site?: string }) {
  const [state, action, pending] = useActionState<RequestState, FormData>(submitRequest, { kind: "idle" })
  const said = pending
    ? "Sending the request…"
    : state.kind === "error"
      ? state.message
      : state.kind === "accepted" && state.status === "already_available"
        ? `We already have ${state.domain}.`
        : state.kind === "accepted" && state.status === "no_policy_found"
          ? `We looked at ${state.domain} recently. ${state.failure?.message ?? FALLBACK_MESSAGE}`
          : state.kind === "accepted"
            ? "Request received. We’ll add it to the analysis queue."
            : ""
  return (
    <>
      <p className="sr-only" role="status" aria-live="polite">
        {said}
      </p>
      <Outcome state={state} action={action} pending={pending} initial={initial} site={site} />
    </>
  )
}

function Outcome({
  state,
  action,
  pending,
  initial,
  site,
}: {
  state: RequestState
  action: (form: FormData) => void
  pending: boolean
  initial: string
  site?: string
}) {
  if (state.kind === "accepted" && state.status === "already_available") {
    return (
      <p className="req-note">
        We already have {state.domain}: <Link href={`/site/${state.domain}`}>see its report</Link>.
      </p>
    )
  }
  if (state.kind === "accepted" && state.status === "no_policy_found") {
    return (
      <p className="req-note">
        We looked at {state.domain} recently. {state.failure?.message ?? FALLBACK_MESSAGE}{" "}
        <Link href={`/site/${state.domain}`}>See what we tried</Link>.
      </p>
    )
  }
  if (state.kind === "accepted") {
    return (
      <>
        <div className="req-box ok">Request received. We’ll add it to the analysis queue.</div>
        {state.requestId !== null && <RequestProgress id={state.requestId} domain={state.domain} />}
      </>
    )
  }
  return (
    <>
      <form action={action} className="req-form">
        {site && <input type="hidden" name="site" value={site} />}
        <label>
          <span className="sr-only">{site ? `Link to ${site}’s policy` : "Domain or policy URL"}</span>
          <input
            name="domain"
            defaultValue={initial}
            placeholder={site ? `https://${site}/privacy` : "example.com or https://example.com/privacy"}
          />
        </label>
        <button type="submit" disabled={pending}>
          Request analysis
        </button>
      </form>
      {state.kind === "error" && <p className="req-note">{state.message}</p>}
    </>
  )
}
