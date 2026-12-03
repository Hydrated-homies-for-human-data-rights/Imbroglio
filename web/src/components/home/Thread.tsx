"use client"

import { useEffect, useRef } from "react"
import { threadStore } from "./reach"

// The pink thread that runs the length of the front page.
//
// It is one SVG path laid over the page, routed through elements marked
// `data-thread="<id>"`, in the order `route` gives, turning at right angles
// (down first, then across). The corners are rounded and the straight runs
// sag a little, so it reads as a thread and not a wire. Its drawn length
// follows the reader: the tip sits about 70% of the way down the viewport, so
// scrolling pulls the thread. The tip's position is published through
// threadStore; every <Reach> element flips its data-reached attribute once
// the thread has passed it, and the CSS in home.css does the tinting and the
// pins. With reduced motion the whole thread is drawn and everything is
// reached.
//
// `drive="time"` draws the whole thread once, over `duration` ms from when
// the page loads, instead of following the scroll. No page uses it now: the
// about and privacy pages did, and a thread drawing itself while the reader
// sat still read as a glitch, so they follow the scroll like the rest.

export type Side = "left" | "right" | "top" | "bottom" | "center"
export type Stop = { id: string; side: Side }
export type Drive = "scroll" | "time"

type Pt = { x: number; y: number }
type Sample = { l: number; x: number; y: number }

const CORNER = 34 // corner radius, px
const WAVE_LEN = 230 // px from crest to crest along a run
const WAVE_AMP = 2.2 // px the run strays from straight
const DENSE = 6 // px between points of the polyline the scroll reads

const f = (v: number) => v.toFixed(1)

// Points along a Bézier (2 control points for a line, 3 for a quadratic, 4
// for a cubic), about DENSE apart, appended to `out` (its start is already
// there). The scroll reads the thread from these instead of asking the
// browser: getPointAtLength walks the path from its start on every call, and
// the 8,000 calls a long page needed held the research page for seconds.
function bezier(out: Pt[], c: Pt[]) {
  let len = 0
  for (let i = 1; i < c.length; i++) len += Math.hypot(c[i].x - c[i - 1].x, c[i].y - c[i - 1].y)
  const n = Math.max(1, Math.ceil(len / DENSE))
  for (let k = 1; k <= n; k++) {
    const t = k / n
    let q = c
    while (q.length > 1) {
      const prev = q
      q = prev.slice(1).map((p, i) => ({ x: prev[i].x + (p.x - prev[i].x) * t, y: prev[i].y + (p.y - prev[i].y) * t }))
    }
    out.push(q[0])
  }
}

// radius of the rounded corner at pts[k]: never more than half a neighbour
const radius = (pts: Pt[], k: number) => {
  const a = Math.hypot(pts[k].x - pts[k - 1].x, pts[k].y - pts[k - 1].y)
  const b = Math.hypot(pts[k + 1].x - pts[k].x, pts[k + 1].y - pts[k].y)
  return Math.min(CORNER, a / 2, b / 2)
}

// cubic Béziers through every point (Catmull-Rom)
const through = (q: Pt[], dense: Pt[]): string => {
  let d = ""
  for (let j = 0; j < q.length - 1; j++) {
    const p0 = q[j - 1] ?? q[j]
    const p1 = q[j]
    const p2 = q[j + 1]
    const p3 = q[j + 2] ?? p2
    const c1 = { x: p1.x + (p2.x - p0.x) / 6, y: p1.y + (p2.y - p0.y) / 6 }
    const c2 = { x: p2.x - (p3.x - p1.x) / 6, y: p2.y - (p3.y - p1.y) / 6 }
    d += `C${f(c1.x)} ${f(c1.y)} ${f(c2.x)} ${f(c2.y)} ${f(p2.x)} ${f(p2.y)}`
    bezier(dense, [p1, c1, c2, p2])
  }
  return d
}

// The polyline with right-angle corners, as a thread: the SVG path, and the
// same curve as a dense polyline.
function threadPath(pts: Pt[]): { d: string; dense: Pt[] } {
  if (pts.length < 2) return { d: "", dense: [] }
  let d = `M${f(pts[0].x)} ${f(pts[0].y)}`
  const dense: Pt[] = [pts[0]]
  let cur = pts[0]
  let phase = 0
  for (let i = 1; i < pts.length; i++) {
    const a = pts[i - 1]
    const b = pts[i]
    const L = Math.hypot(b.x - a.x, b.y - a.y)
    if (L < 0.5) continue
    const ux = (b.x - a.x) / L
    const uy = (b.y - a.y) / L
    const rIn = i > 1 ? radius(pts, i - 1) : 0
    const rOut = i < pts.length - 1 ? radius(pts, i) : 0
    const s = { x: a.x + ux * rIn, y: a.y + uy * rIn }
    const e = { x: b.x - ux * rOut, y: b.y - uy * rOut }
    // round the corner we are leaving
    if (rIn) {
      d += `Q${f(a.x)} ${f(a.y)} ${f(s.x)} ${f(s.y)}`
      bezier(dense, [cur, a, s])
    }
    // the run, with a sideways sway that dies out at both ends
    const run = L - rIn - rOut
    const n = Math.floor(run / (WAVE_LEN / 2))
    const chain: Pt[] = [s]
    for (let k = 1; k <= n; k++) {
      const t = k / (n + 1)
      const along = run * t
      const off = Math.sin(phase + (along / WAVE_LEN) * Math.PI * 2) * WAVE_AMP * Math.sin(Math.PI * t)
      chain.push({ x: s.x + ux * along - uy * off, y: s.y + uy * along + ux * off })
    }
    chain.push(e)
    phase += (run / WAVE_LEN) * Math.PI * 2
    if (n) d += through(chain, dense)
    else {
      d += `L${f(e.x)} ${f(e.y)}`
      bezier(dense, [s, e])
    }
    cur = e
  }
  return { d, dense }
}

const smooth = (v: number) => v * v * (3 - 2 * v)

export default function Thread({
  route,
  drive = "scroll",
  duration = 3200,
  delay = 400,
}: {
  route: Stop[]
  drive?: Drive
  duration?: number
  delay?: number
}) {
  const svgRef = useRef<SVGSVGElement>(null)
  const pathRef = useRef<SVGPathElement>(null)
  const tipRef = useRef<SVGCircleElement>(null)

  useEffect(() => {
    const svg = svgRef.current
    const path = pathRef.current
    const tip = tipRef.current
    if (!svg || !path || !tip) return
    const root = svg.parentElement as HTMLElement
    const reduced = window.matchMedia("(prefers-reduced-motion: reduce)").matches

    let samples: Sample[] = []
    let total = 0
    let lastD = ""
    let lastBox = ""
    let raf = 0
    const t0 = performance.now() + delay

    // Time mode: the drawn length is a share of the whole, by the clock.
    const updateByTime = (now: number) => {
      const rr = root.getBoundingClientRect()
      const p = reduced ? 1 : smooth(Math.min(1, Math.max(0, (now - t0) / duration)))
      const drawn = total * p
      let at: Pt = samples[0] ?? { x: 0, y: 0 }
      for (const s of samples) {
        if (s.l > drawn) break
        at = s
      }
      path.style.strokeDashoffset = `${Math.max(0, total - drawn)}`
      tip.style.transform = `translate(${f(at.x)}px, ${f(at.y)}px)`
      tip.style.opacity = drawn > 8 ? "1" : "0"
      threadStore.set(at.y + rr.top + window.scrollY)
      if (p < 1) raf = requestAnimationFrame(updateByTime)
    }

    const point = (s: Stop, rr: DOMRect): Pt | null => {
      const el = root.querySelector<HTMLElement>(`[data-thread="${s.id}"]`)
      if (!el) return null
      const r = el.getBoundingClientRect()
      const x = s.side === "left" ? r.left : s.side === "right" ? r.right : r.left + r.width / 2
      const y = s.side === "top" ? r.top : s.side === "bottom" ? r.bottom : r.top + r.height / 2
      return { x: x - rr.left, y: y - rr.top }
    }

    const update = () => {
      if (drive === "time") {
        cancelAnimationFrame(raf)
        raf = requestAnimationFrame(updateByTime)
        return
      }
      const rr = root.getBoundingClientRect()
      // The tip sits 70% of the way down the viewport, and reaches the very
      // end of the thread as the page reaches the end of its scroll, so the
      // close is drawn even though it can never be scrolled to 70%.
      // Before the reader scrolls, nothing is drawn past the knot: the thread
      // may only run ahead of the knot's end by 1.6 times the distance
      // scrolled, so it catches up with the 70% line within a short pull.
      const vh = window.innerHeight
      const maxScroll = Math.max(1, document.documentElement.scrollHeight - vh)
      const sf = Math.min(1, window.scrollY / maxScroll)
      const start = samples[0]?.y ?? 0
      const targetY = reduced
        ? Number.POSITIVE_INFINITY
        : Math.min(-rr.top + vh * (0.7 + 0.4 * sf * sf), start + window.scrollY * 1.6)
      // drawn up to the first point of the path below the target line. A run
      // across the page sways a little, so allow it that much.
      let drawn = 0
      let at: Pt = samples[0] ?? { x: 0, y: 0 }
      for (let i = 0; i < samples.length; i++) {
        const s = samples[i]
        if (s.y > targetY + WAVE_AMP + 0.5) {
          const prev = samples[i - 1]
          if (prev && s.y > prev.y) {
            const k = Math.min(1, Math.max(0, (targetY - prev.y) / (s.y - prev.y)))
            drawn = prev.l + (s.l - prev.l) * k
            at = { x: prev.x + (s.x - prev.x) * k, y: prev.y + (s.y - prev.y) * k }
          }
          break
        }
        drawn = s.l
        at = s
      }
      path.style.strokeDashoffset = `${Math.max(0, total - drawn)}`
      tip.style.transform = `translate(${f(at.x)}px, ${f(at.y)}px)`
      tip.style.opacity = drawn > 8 ? "1" : "0"
      threadStore.set(targetY + rr.top + window.scrollY)
    }

    const build = () => {
      const rr = root.getBoundingClientRect()
      const raw = route.map((s) => point(s, rr)).filter((p): p is Pt => p !== null)
      const pts: Pt[] = []
      for (const p of raw) {
        const prev = pts[pts.length - 1]
        // The thread only ever runs down the page. If a stop sits above the
        // one before it (on phones the about page's rail ends a little below
        // its closing line), that run stops at the stop's height instead of
        // overshooting and climbing back.
        if (prev && pts.length > 1 && p.y < prev.y - 0.5) prev.y = Math.max(p.y, pts[pts.length - 2].y)
        if (prev && Math.abs(prev.x - p.x) > 0.5 && Math.abs(prev.y - p.y) > 0.5) pts.push({ x: prev.x, y: p.y })
        // A point in the middle of a straight line is no corner. Drop it, and
        // above all drop one the line runs past and then doubles back from:
        // the research page's knot ends left of its first line's right end,
        // so the thread stepped right to that end, then reversed across the
        // page over itself, leaving a jut at the turn.
        while (pts.length >= 2) {
          const a = pts[pts.length - 2]
          const b = pts[pts.length - 1]
          const flat = Math.abs(a.y - b.y) < 0.5 && Math.abs(b.y - p.y) < 0.5
          const plumb = Math.abs(a.x - b.x) < 0.5 && Math.abs(b.x - p.x) < 0.5
          if (flat || plumb) pts.pop()
          else break
        }
        pts.push(p)
      }
      const { d, dense } = threadPath(pts)
      const box = `0 0 ${rr.width} ${rr.height}`
      // fonts loading and the resize observer both ask again; nothing moved
      if (d === lastD && box === lastBox) return update()
      lastD = d
      lastBox = box
      svg.setAttribute("viewBox", box)
      path.setAttribute("d", d)
      total = path.getTotalLength()
      // lengths along the polyline, scaled to the browser's own measure of
      // the path so the dash offsets line up with what it draws
      let run = 0
      samples = dense.map((p, i) => {
        if (i) run += Math.hypot(p.x - dense[i - 1].x, p.y - dense[i - 1].y)
        return { l: run, x: p.x, y: p.y }
      })
      const scale = run > 0 ? total / run : 0
      for (const s of samples) s.l *= scale
      // lay the thread out without the easing the scroll uses
      path.style.transition = "none"
      tip.style.transition = "none"
      path.style.strokeDasharray = `${total}`
      update()
      void path.getBoundingClientRect()
      path.style.transition = ""
      tip.style.transition = ""
    }

    const onScroll = () => {
      cancelAnimationFrame(raf)
      raf = requestAnimationFrame(update)
    }
    // its own frame, so a scroll right after the page grows (a streamed
    // section arriving, a jump to an #anchor) can't cancel the re-measure
    let rafBuild = 0
    const onResize = () => {
      cancelAnimationFrame(rafBuild)
      rafBuild = requestAnimationFrame(build)
    }

    build()
    const ro = new ResizeObserver(onResize)
    ro.observe(root)
    if (drive === "scroll") window.addEventListener("scroll", onScroll, { passive: true })
    window.addEventListener("resize", onResize)
    document.fonts?.ready.then(build).catch(() => {})
    return () => {
      ro.disconnect()
      window.removeEventListener("scroll", onScroll)
      window.removeEventListener("resize", onResize)
      cancelAnimationFrame(raf)
      cancelAnimationFrame(rafBuild)
    }
  }, [route, drive, duration, delay])

  return (
    <svg ref={svgRef} className="thread-svg" aria-hidden="true" preserveAspectRatio="none">
      <path ref={pathRef} className="thread-path" d="" />
      <circle ref={tipRef} className="thread-tip" r="4" />
    </svg>
  )
}
