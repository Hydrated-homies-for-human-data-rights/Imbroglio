import { Fragment } from "react"
import type { ChangeEdit } from "@/lib/api"
import { pieces } from "@/lib/wordDiff"

// A changed sentence, marked the way an editor marks a page: words that went
// are struck, words that came in sit on the thread. <del> and <ins> carry the
// meaning without the color; a screen reader also gets it in words.
export default function Marked({ edit }: { edit: ChangeEdit }) {
  return pieces(edit).map((p, i) => (
    <Fragment key={i}>
      {i > 0 && " "}
      {p.kind === "same" ? (
        p.text
      ) : p.kind === "old" ? (
        <del>
          <span className="sr-only">Removed: </span>
          {p.text}
        </del>
      ) : (
        <ins>
          <span className="sr-only">Added: </span>
          {p.text}
        </ins>
      )}
    </Fragment>
  ))
}
