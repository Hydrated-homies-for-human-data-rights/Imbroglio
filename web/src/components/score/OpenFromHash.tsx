"use client"

import { useEffect } from "react"

// The steps on How we score are folded (<details>). A link to one of them
// (#step-2, from the summary row or from elsewhere) should land on it open,
// so this opens the target when the page loads with that hash, when the hash
// changes, and when a same-page link is clicked again after the reader closed
// the step. It only ever opens: it never closes what a reader opened.
export default function OpenFromHash() {
  useEffect(() => {
    const open = (id: string) => {
      if (!id) return
      const el = document.getElementById(id)
      if (el instanceof HTMLDetailsElement && !el.open) el.open = true
    }
    const fromHash = () => open(decodeURIComponent(window.location.hash.slice(1)))
    const onClick = (e: MouseEvent) => {
      const a = e.target instanceof Element ? e.target.closest("a[href^='#']") : null
      if (a) open(decodeURIComponent((a.getAttribute("href") ?? "").slice(1)))
    }
    fromHash()
    window.addEventListener("hashchange", fromHash)
    document.addEventListener("click", onClick)
    return () => {
      window.removeEventListener("hashchange", fromHash)
      document.removeEventListener("click", onClick)
    }
  }, [])
  return null
}
