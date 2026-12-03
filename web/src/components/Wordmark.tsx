import Link from "next/link"
import LogoGlyph from "./LogoGlyph"

// The one wordmark, top left on every page: the dotted-i glyph and
// "mbroglio", with no period. home/chrome's Masthead and BottomBar use it on
// every page, and its styles live in globals.css with the face set there.
export default function Wordmark() {
  return (
    <Link href="/" className="wordmark" aria-label="Imbroglio home">
      <LogoGlyph />
      mbroglio
    </Link>
  )
}
