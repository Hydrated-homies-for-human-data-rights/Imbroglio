"use client"

import { useEffect, useRef, useState } from "react"
import { CheckIcon } from "./design"

// Copies a short request the reader can send a company, for when we found
// no page of theirs for it. Nothing leaves the browser. If the clipboard
// can't be used, the request is shown so it can be copied by hand.
async function toClipboard(text: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text)
    return true
  } catch {
    // older browsers, or a page without clipboard access
    try {
      const area = document.createElement("textarea")
      area.value = text
      area.setAttribute("readonly", "")
      area.style.position = "fixed"
      area.style.opacity = "0"
      document.body.appendChild(area)
      area.select()
      const ok = document.execCommand("copy")
      area.remove()
      return ok
    } catch {
      return false
    }
  }
}

// two overlapping sheets, the usual sign for copy
function CopyIcon() {
  return (
    <svg aria-hidden="true" viewBox="0 0 16 16" width="15" height="15" fill="none" stroke="currentColor" strokeWidth="1.6">
      <rect x="5.5" y="5.5" width="8" height="8.5" rx="1.5" />
      <path d="M10.5 5.5V3.5A1.5 1.5 0 0 0 9 2H3.5A1.5 1.5 0 0 0 2 3.5V9a1.5 1.5 0 0 0 1.5 1.5h2" />
    </svg>
  )
}

export default function CopyRequest({
  request,
  label = "Copy a request to send them",
}: {
  request: string
  label?: string
}) {
  const [state, setState] = useState<"idle" | "copied" | "failed">("idle")
  const reset = useRef<ReturnType<typeof setTimeout>>(undefined)
  useEffect(() => () => clearTimeout(reset.current), [])

  const copy = async () => {
    const ok = await toClipboard(request)
    setState(ok ? "copied" : "failed")
    clearTimeout(reset.current)
    if (ok) reset.current = setTimeout(() => setState("idle"), 4000)
  }

  return (
    <>
      <button
        type="button"
        onClick={copy}
        className="inline-flex min-h-11 items-center gap-2 rounded-lg border-[1.5px] border-[#11253a] bg-white px-5 text-[15px] font-semibold text-[#11253a] transition hover:bg-[#fdedf3] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#11253a]"
      >
        {state === "copied" ? (
          <>
            <CheckIcon />
            Copied
          </>
        ) : (
          <>
            <CopyIcon />
            {label}
          </>
        )}
      </button>
      <span role="status" aria-live="polite" className="sr-only">
        {state === "copied"
          ? "Copied the request. Paste it into an email or their contact form."
          : state === "failed"
            ? "Couldn’t copy. The request is shown below."
            : ""}
      </span>
      {state === "failed" && (
        <p className="order-last mt-2 w-full whitespace-pre-line rounded-lg border border-[#dfe4ea] bg-[#f7fafc] p-3 text-sm text-[#183149] select-all">
          {request}
        </p>
      )}
    </>
  )
}
