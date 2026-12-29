import type { ChangeEdit } from "./api"

export type Piece = { kind: "same" | "old" | "new"; text: string }

// The words two versions of a sentence share, and the ones that differ, in
// reading order: a longest-common-subsequence walk over whole words. The
// pipeline sends sentences of at most 160 words, so the table stays small.
function diff(a: string[], b: string[]): Piece[] {
  const n = a.length
  const m = b.length
  const best = Array.from({ length: n + 1 }, () => new Uint16Array(m + 1))
  for (let i = n - 1; i >= 0; i--)
    for (let j = m - 1; j >= 0; j--)
      best[i][j] = a[i] === b[j] ? best[i + 1][j + 1] + 1 : Math.max(best[i + 1][j], best[i][j + 1])
  const out: { kind: Piece["kind"]; words: string[] }[] = []
  const add = (kind: Piece["kind"], w: string) => {
    const last = out[out.length - 1]
    if (last?.kind === kind) last.words.push(w)
    else out.push({ kind, words: [w] })
  }
  let i = 0
  let j = 0
  while (i < n || j < m) {
    if (i < n && j < m && a[i] === b[j]) {
      add("same", a[i++])
      j++
    } else if (i < n && (j >= m || best[i + 1][j] >= best[i][j + 1])) add("old", a[i++])
    else add("new", b[j++])
  }
  return out.map((p) => ({ kind: p.kind, text: p.words.join(" ") }))
}

const KEEP = 9 // words of an unchanged run kept beside a change

// Long unchanged runs are cut to the words around the change.
function trim(pieces: Piece[]): Piece[] {
  return pieces.map((p, k) => {
    const w = p.text.split(" ")
    if (p.kind !== "same" || w.length <= KEEP * 2 + 4) return p
    const head = k === 0 ? "" : w.slice(0, KEEP).join(" ")
    const tail = k === pieces.length - 1 ? "" : w.slice(-KEEP).join(" ")
    return { kind: "same", text: [head, tail].join(" … ").trim() }
  })
}

export function pieces(edit: ChangeEdit): Piece[] {
  if (edit.old === null) return [{ kind: "new", text: edit.new ?? "" }]
  if (edit.new === null) return [{ kind: "old", text: edit.old }]
  return trim(diff(edit.old.split(/\s+/), edit.new.split(/\s+/)))
}
