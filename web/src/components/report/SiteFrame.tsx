import { BottomBar, Masthead } from "@/components/home/chrome"
import SearchBox from "@/components/home/SearchBox"
import "@/components/home/home.css"
import "./report-page.css"

// The frame around every page about one site (its report, its change
// history, and the states before there is a report): the same pink
// masthead and bottom bar as the rest of the site, with the search line in
// the masthead. The page inside brings its own <main id="main">.
export default function SiteFrame({ children }: { children: React.ReactNode }) {
  return (
    <div className="home site-frame">
      <Masthead section="/sites" search={<SearchBox />} />
      {children}
      <BottomBar />
    </div>
  )
}
