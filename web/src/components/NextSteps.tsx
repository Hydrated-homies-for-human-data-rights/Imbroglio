import Link from "next/link"
import type { Site } from "@/lib/api"
import { buildNextSteps, type NextStep } from "@/lib/nextSteps"
import CopyRequest from "./CopyRequest"
import SitePageButton from "./SitePageButton"
import { ratingOf } from "./design"

// "What you can do on {domain}", under the category breakdown. Options,
// not orders: no numbers, and each one starts "If you want". The steps come
// from lib/nextSteps.ts; this only lays them out.
export default function NextSteps({ site, className = "" }: { site: Site; className?: string }) {
  const built = buildNextSteps(site)
  if (!built) return null

  const asks = built.steps.some((s) => s.action?.kind === "copy")

  return (
    <section aria-labelledby="next-steps" className={className}>
      <h2 id="next-steps">What you can do on {site.domain}</h2>
      <p className="sec-lede">
        Options that match what this report found.
        {asks && ` Where we found no page on ${site.domain}, copy a request to send them.`}
      </p>
      {built.nothingConcerning && <p className="sec-lede">Nothing in this report took points off.</p>}
      <ul className="next-list">
        {built.steps.map((step) => (
          <StepItem key={step.key} step={step} domain={site.domain} />
        ))}
      </ul>
    </section>
  )
}

// One option: where it comes from and what it is on the left, the reason, the
// button and the guide on the right. Styled by report/report-page.css.
function StepItem({ step, domain }: { step: NextStep; domain: string }) {
  const a = step.action
  return (
    <li className={`next-item${step.general ? " general" : ""}`}>
      <div>
        <p className="lbl mono">
          {step.from ? (
            <>
              {step.from.name} ·{" "}
              <span className="tier" data-tier={step.from.tier}>
                {ratingOf[step.from.tier]}
              </span>
            </>
          ) : (
            "On every site"
          )}
        </p>
        <h3>{step.title}</h3>
      </div>
      <div>
        {step.body.length > 0 && <p className="next-body">{step.body.join(" ")}</p>}
        {a && (
          <div className="act-row">
            {a.kind === "copy" ? (
              <CopyRequest request={a.request} label={a.label} />
            ) : (
              <>
                <SitePageButton href={a.href} text={a.text} domain={domain} />
                <span className="act-note">Their own page, on {domain}.</span>
              </>
            )}
          </div>
        )}
        <Link href={step.guide.href} className="guide">
          {/* one inline run, so the arrow follows the last word instead of
              sitting alone at the right edge when the text wraps */}
          {step.guide.text}
          <span aria-hidden="true">&nbsp;→</span>
        </Link>
      </div>
    </li>
  )
}
