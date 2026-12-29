"""The change log behind the "What changed" page and each site's history.

Two halves. The worker runs `refresh`, which compares the texts of every
change event not compared yet (changes.py) and keeps the result on the event.
The API runs `listing`, which reads those results and works out which changes
moved a rating. No model is involved in either.

A rating move is only claimed when the answer that changed is quoted from a
sentence that changed. Two readings of the same words can differ, and that is
our doing, not the site's. "Before" is the current reading with just those
answers put back.
"""

from __future__ import annotations

import logging
import threading
import time

from psycopg.types.json import Jsonb

from . import changes, scorer
from .rubric import NOT_DISCLOSED, load as load_rubric

log = logging.getLogger(__name__)

KEEP_EDITS = 60     # sentences stored per event, most quotable first


# --- comparing: the worker's half ---------------------------------------------

def refresh(conn, stop: threading.Event | None = None, limit: int | None = None) -> int:
    """Compare every event that is new, was compared by an older rule, or
    whose document has a newer version since. One document at a time, each
    committed on its own. Returns how many events were compared."""
    due = conn.execute(
        """SELECT e.document_id, array_agg(e.id ORDER BY e.id)
           FROM change_events e
           WHERE e.old_version_id IS NOT NULL
             AND (e.compare_rule IS DISTINCT FROM %s OR e.compared_to IS DISTINCT FROM
                  (SELECT max(v.id) FROM document_versions v WHERE v.document_id = e.document_id))
           GROUP BY e.document_id ORDER BY max(e.detected_at) DESC LIMIT %s""",
        (changes.RULE, limit)).fetchall()
    conn.commit()
    done = 0
    for document_id, events in due:
        if stop is not None and stop.is_set():
            break
        try:
            done += _compare_document(conn, document_id, events)
            conn.commit()
        except Exception:   # one odd document never stops the rest
            conn.rollback()
            log.exception("comparing the changes of document %s failed", document_id)
    if done:
        log.info("change log: compared %d event(s)", done)
    return done


def _compare_document(conn, document_id: int, events: list[int]) -> int:
    versions = conn.execute(
        "SELECT id, normalized_text FROM document_versions WHERE document_id = %s ORDER BY fetched_at, id",
        (document_id,)).fetchall()
    at = {v[0]: i for i, v in enumerate(versions)}
    texts = [v[1] for v in versions]
    rows = conn.execute("SELECT id, old_version_id, new_version_id FROM change_events WHERE id = ANY(%s)",
                        (events,)).fetchall()
    conn.commit()   # the comparing below can take seconds; hold nothing open
    for event_id, old, new in rows:
        i, j = at[old], at[new]
        d = changes.compare(texts[i], texts[j], texts[:i], texts[j + 1:])
        edits = sorted(({"old": e.old, "new": e.new, "topics": changes.topics(e), "weight": changes.weight(e)}
                        for e in d.edits), key=lambda e: -e["weight"])
        conn.execute(
            """UPDATE change_events SET kind = %s, edits = %s, sentences = %s, compared_to = %s, compare_rule = %s
               WHERE id = %s""",
            (d.kind, Jsonb(edits[:KEEP_EDITS]), len(edits), max(at), changes.RULE, event_id))
    return len(rows)


# --- reading: the API's half --------------------------------------------------

def listing(conn, rubric_version: str, domain: str | None = None, show: int = 3) -> list[dict]:
    """Every real change, newest first, with `show` sentences each; for one
    site when `domain` is given. Held documents, and versions stored before a
    lifted hold (the wrong page), are left out."""
    rows = conn.execute(
        f"""SELECT e.id, s.domain, d.id, s.id, d.doc_type, d.url, e.detected_at,
                   e.old_version_id, e.new_version_id, e.edits, e.sentences
            FROM change_events e
            JOIN documents d ON d.id = e.document_id AND d.held_reason IS NULL
            JOIN services s ON s.id = d.service_id
            JOIN document_versions o ON o.id = e.old_version_id
            WHERE e.kind = 'changed' AND o.fetched_at >= coalesce(d.valid_from, '-infinity'::timestamptz)
              {"AND s.domain = %(domain)s" if domain else ""}
            ORDER BY e.detected_at DESC, e.id DESC""", {"domain": domain}).fetchall()
    if not rows:
        return []
    ratings = _Ratings(conn, load_rubric(rubric_version), sorted({r[3] for r in rows}))
    ratings.load_quotes([(r[2], r[7], r[8]) for r in rows])
    out = []
    for event_id, site, doc, service, doc_type, url, found, old, new, edits, sentences in rows:
        moved, rating = ratings.move(service, doc, old, new, edits)
        proof = tuple(changes._key(m.quotes[0])[:60] for m in moved if m.quotes)
        if proof:
            for e in edits:
                e["weight"] = changes.weight(changes.Edit(e["old"], e["new"]), proof)
            edits.sort(key=lambda e: -e["weight"])
        seen = [t for e in edits for t in e["topics"]]
        out.append({
            "id": event_id, "domains": [site], "type": doc_type, "url": url, "found_at": found,
            "topics": sorted(set(seen), key=lambda t: (-seen.count(t), t)), "sentences": sentences,
            "rating": rating, "answers": [m.answer for m in moved], "weight": edits[0]["weight"],
            "edits": [{k: e[k] for k in ("old", "new", "topics")} for e in edits[:show]]})
    return out


def together(entries: list[dict]) -> list[dict]:
    """Sites that share a document (one company, two domains) change
    together: one entry naming them all."""
    out: dict[tuple, dict] = {}
    for e in entries:
        key = (e["found_at"].date(), e["type"], e["sentences"], repr(e["edits"]))
        if key in out:
            out[key]["domains"].append(e["domains"][0])
        else:
            out[key] = {**e, "domains": list(e["domains"])}
    return list(out.values())


class _Moved:
    def __init__(self, rubric, check_id: str, was: str, now: str, quotes: list[str]) -> None:
        check = rubric.check(check_id)

        def said(status: str) -> str | None:
            s = check.statuses.get(status)
            return (s.plain or s.meaning) if s else None

        self.quotes = quotes
        self.answer = {"question": check.question, "was": said(was), "now": said(now)}


class _Ratings:
    """The answers on every rated version of these sites' documents."""

    def __init__(self, conn, rubric, services: list[int]) -> None:
        self.conn, self.rubric = conn, rubric
        self.versions: dict[int, list[int]] = {}     # document -> version ids, oldest first
        self.documents: dict[int, list[int]] = {}    # service -> its documents
        self.answers: dict[int, dict[str, tuple[str, bool]]] = {}
        known = {c.id for c in rubric.checks}
        for service, doc, version, found in conn.execute(
                """SELECT d.service_id, d.id, v.id,
                          (SELECT jsonb_object_agg(f.check_id, jsonb_build_array(f.status, f.verified))
                           FROM findings f WHERE f.version_id = v.id AND f.rubric_version = %s
                             AND f.withdrawn_at IS NULL)
                   FROM documents d JOIN document_versions v ON v.document_id = d.id
                   WHERE d.service_id = ANY(%s) AND d.held_reason IS NULL
                     AND v.fetched_at >= coalesce(d.valid_from, '-infinity'::timestamptz)
                   ORDER BY d.id, v.fetched_at, v.id""", (rubric.version, services)).fetchall():
            if doc not in self.versions:
                self.versions[doc] = []
                self.documents.setdefault(service, []).append(doc)
            self.versions[doc].append(version)
            if found:
                self.answers[version] = {c: (s, ok) for c, (s, ok) in found.items() if c in known}

    def _readings(self, doc: int, old: int, new: int) -> tuple[int, int, list[str]] | None:
        """The rated versions on each side of a change, and the checks they
        answer differently."""
        ids = self.versions.get(doc, [])
        if old not in ids or new not in ids:
            return None
        was = next((v for v in reversed(ids[:ids.index(old) + 1]) if v in self.answers), None)
        now = next((v for v in ids[ids.index(new):] if v in self.answers), None)
        if was is None or now is None:
            return None
        a, b = self.answers[was], self.answers[now]
        return was, now, sorted(c for c in a.keys() & b.keys() if a[c][0] != b[c][0])

    def load_quotes(self, events: list[tuple[int, int, int]]) -> None:
        """The verified quotes behind every answer that differs, in one query."""
        want = [(v, c) for e in events if (r := self._readings(*e)) for v in r[:2] for c in r[2]]
        self.quotes = {(v, c): [q for q, ok in zip(quotes or [], flags or []) if ok]
                       for v, c, quotes, flags in self.conn.execute(
            """SELECT version_id, check_id, quotes, quotes_verified FROM findings
               WHERE rubric_version = %s AND withdrawn_at IS NULL
                 AND (version_id, check_id) IN (SELECT * FROM unnest(%s::int[], %s::text[]))""",
            (self.rubric.version, [v for v, _ in want], [c for _, c in want])).fetchall()}

    def move(self, service: int, doc: int, old: int, new: int, edits: list[dict]) -> tuple[list[_Moved], dict | None]:
        """The answers this change moved, and the site's rating before and
        after when that moved too."""
        reading = self._readings(doc, old, new)
        if reading is None or not reading[2]:
            return [], None
        was, now, differ = reading
        a, b = self.answers[was], self.answers[now]
        added = " ".join(changes._key(e["new"]) for e in edits if e["new"] and e["topics"])
        cut = " ".join(changes._key(e["old"]) for e in edits if e["old"] and e["topics"])

        def among(quotes: list[str], text: str) -> list[str]:
            return [q for q in quotes if (k := changes._key(q)[:80]) and k in text]

        moved, before = [], dict(b)
        for c in differ:
            proof = among(self.quotes.get((now, c), []), added)
            if not proof and b[c][0] == NOT_DISCLOSED:
                proof = among(self.quotes.get((was, c), []), cut)
            if proof:
                moved.append(_Moved(self.rubric, c, a[c][0], b[c][0], proof))
                before[c] = a[c]
        if not moved:
            return [], None
        others = []     # the site's other document, as it is rated today
        for d in self.documents[service]:
            rated = [v for v in self.versions[d] if v in self.answers]
            if d != doc and rated:
                others.append(self.answers[rated[-1]])
        old_rating, new_rating = self._rate([before, *others]), self._rate([b, *others])
        if old_rating is None or new_rating is None or old_rating == new_rating:
            return moved, None
        return moved, {"was": old_rating, "now": new_rating}

    def _rate(self, documents: list[dict]) -> dict | None:
        scored = [scorer.ScoredFinding(c, s, ok) for d in documents for c, (s, ok) in d.items()]
        _, head = scorer.rate(self.rubric, scored)
        sc = scorer.score(self.rubric, scored, head)
        return {"tier": head, "score": sc.value} if sc else None


# The full list reads a few hundred change events, so it is kept for a while.
CACHE_SECONDS = 1800.0
_cache: tuple[float, dict] | None = None
_lock = threading.Lock()


def everything(conn, rubric_version: str) -> dict:
    """What GET /v1/changes answers."""
    global _cache
    with _lock:     # held while building, so a rush of visitors builds it once
        if _cache and time.monotonic() - _cache[0] < CACHE_SECONDS:
            return _cache[1]
        entries = listing(conn, rubric_version)
        since, differed = conn.execute("SELECT min(detected_at), count(*) FROM change_events").fetchone()
        found = {"since": since, "differed": differed, "sites": len({e["domains"][0] for e in entries}),
                 "changes": together(entries)}
        _cache = (time.monotonic(), found)
        return found


def clear_cache() -> None:
    global _cache
    with _lock:
        _cache = None
