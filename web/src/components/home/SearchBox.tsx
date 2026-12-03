// The search line that sits in the masthead on the search page and on every
// site page (report, history, the in-between states). A plain GET form to
// /search, so it works without JavaScript.
export default function SearchBox({ q = "" }: { q?: string }) {
  return (
    <form action="/search" className="search find-box" role="search">
      <label className="sr-only" htmlFor="q-find">
        Search a site or service
      </label>
      <input id="q-find" name="q" defaultValue={q} placeholder="Search a site or service" autoComplete="off" />
      <button type="submit" aria-label="Search">
        ↵
      </button>
    </form>
  )
}
