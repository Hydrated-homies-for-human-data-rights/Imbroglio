// A site's own page for an option (its opt-out, its data download), as a
// real button in the site's pink rather than a link inside a sentence.
// Opens on the site itself, in a new tab.

// Link text as harvested from the site ("close your account.") read as a
// button label ("Close your account"), without the quote marks some pages
// keep around it.
export const asButton = (text: string) => {
  const t = text
    .trim()
    .replace(/^['"‘“]+|['"’”]+$/g, "")
    .replace(/[.:;,]+$/, "")
    .trim()
  return t ? t.charAt(0).toUpperCase() + t.slice(1) : text
}

export default function SitePageButton({ href, text, domain }: { href: string; text: string; domain: string }) {
  return (
    <a
      href={href}
      target="_blank"
      rel="noopener noreferrer"
      className="site-btn inline-flex min-h-11 items-center gap-2 rounded-lg bg-[#f79ac0] px-5 text-[15px] font-semibold text-[#11253a] transition hover:bg-[#e6739f] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#11253a]"
    >
      {asButton(text)}
      <span aria-hidden="true">↗</span>
      <span className="sr-only"> (on {domain}, opens in a new tab)</span>
    </a>
  )
}
