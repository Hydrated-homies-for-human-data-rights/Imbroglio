"use client"

import Link from "next/link"
import { usePathname } from "next/navigation"
import RequestForm from "@/components/RequestForm"
import SiteFrame from "@/components/report/SiteFrame"
import { cleanDomain } from "@/lib/format"

// A report or history page for a site we have nothing on. It is a 404, so
// search engines never index an empty report, but it still offers to
// analyze the site. The domain is read from the address and cleaned the way
// the API cleans it; anything that isn't a domain gets no form. Laid out like
// the report page's other states.
export default function SiteNotFound() {
  const segment = usePathname().split("/")[2] ?? ""
  let domain: string | null = null
  try {
    domain = cleanDomain(decodeURIComponent(segment))
  } catch {}

  return (
    <SiteFrame>
      <main id="main" className="rep rep-state">
        {domain ? (
          <>
            <p className="lbl mono">Privacy report · not read yet</p>
            <h1>{domain}</h1>
            <p className="state-lede">We haven’t read this site yet. Ask us to, and most sites are done in one to three minutes.</p>
            <div className="state-ask">
              <RequestForm initial={domain} />
            </div>
          </>
        ) : (
          <>
            <p className="lbl mono">Privacy report</p>
            <h1>That isn’t a website address.</h1>
            <p className="state-lede">
              Search for the site above, or <Link href="/sites">see every site we’ve rated</Link>.
            </p>
          </>
        )}
      </main>
    </SiteFrame>
  )
}
