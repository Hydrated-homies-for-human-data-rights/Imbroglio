"""Analysis step: stored document version -> findings -> scores.

    ensure_analyzed(conn, version_id)

Called by the worker after a crawl and by the backfill CLI. Order of
preference, cheapest first:

  1. already analyzed with this rubric -> nothing to do
  2. identical text already analyzed for another site (same content hash)
     -> copy those findings, no LLM call (design goal 6, M3)
  3. otherwise one LLM extraction call, if the daily budget allows, and a
     second one when it changes an answer the text gives no reason to change
     (settle_flips)

Every call is recorded in extraction_runs; findings and scores are written in
the same transaction so a scorecard is never half-updated. The row is written
before the call, as a reservation against the daily budget (_reserve), so two
workers can't both pass the budget check and then both spend.
"""

from __future__ import annotations

import logging
import os
from collections.abc import Iterator
from itertools import islice

import psycopg

from . import SERVER_ONLY, scorer
from .llm_extract import Extraction, Finding, check_findings, extract
from .rubric import NOT_DISCLOSED, load
from .verify import lost_passages, verify_quotes

log = logging.getLogger("imbroglio")

RUBRIC_VERSION = os.environ.get("RUBRIC_VERSION", "v0.1")
EXTRACTION_MODEL = os.environ.get("EXTRACTION_MODEL", "claude-sonnet-5")
# Hard ceiling on LLM spend per rolling 24 hours (all callers combined). When
# reached, crawling continues but analysis waits; the Console spend limit is
# the second, independent backstop.
DAILY_BUDGET_USD = float(os.environ.get("EXTRACTION_DAILY_BUDGET_USD", "5"))
_BUDGET_LOCK = 0x1B0C_0012  # check-and-reserve on the budget (recheck ..10, backlog ..11)


def extraction_enabled() -> bool:
    return bool(os.environ.get("ANTHROPIC_API_KEY")) and os.environ.get("EXTRACTION_ENABLED", "1") == "1"


def spent_last_24h(conn: psycopg.Connection) -> float:
    row = conn.execute("""SELECT coalesce(sum(cost_usd), 0) FROM extraction_runs
                          WHERE created_at > now() - interval '24 hours'""").fetchone()
    return float(row[0])


def _has_findings(conn, version_id: int, rubric_version: str) -> bool:
    return conn.execute("SELECT 1 FROM findings WHERE version_id = %s AND rubric_version = %s LIMIT 1",
                        (version_id, rubric_version)).fetchone() is not None


def _reusable_version(conn, version_id: int, rubric_version: str) -> int | None:
    """Another version with the same text that already has findings."""
    row = conn.execute(
        """SELECT other.id FROM document_versions me
           JOIN document_versions other ON other.content_hash = me.content_hash AND other.id <> me.id
           WHERE me.id = %s
             AND EXISTS (SELECT 1 FROM findings f WHERE f.version_id = other.id AND f.rubric_version = %s)
           ORDER BY other.fetched_at DESC LIMIT 1""",
        (version_id, rubric_version),
    ).fetchone()
    return row[0] if row else None


def _write_scores(conn, version_id: int, rubric_version: str) -> dict[str, str]:
    """A withdrawn finding is left out, as if the model had never given it."""
    # A record of the tiers at analysis time, keyed by scorer version. Nothing
    # reads it back: every public answer is scored from findings when asked,
    # so rows from an older scorer stay behind unread (`cli scores-table`).
    rubric = load(rubric_version)
    rows = conn.execute("""SELECT check_id, status, verified FROM findings
                           WHERE version_id = %s AND rubric_version = %s AND withdrawn_at IS NULL""",
                        (version_id, rubric_version)).fetchall()
    tiers = scorer.category_tiers(rubric, [scorer.ScoredFinding(*r) for r in rows])
    for category, tier in tiers.items():
        conn.execute(
            """INSERT INTO scores (version_id, rubric_version, scorer_version, category, tier)
               VALUES (%s, %s, %s, %s, %s)
               ON CONFLICT (version_id, rubric_version, scorer_version, category)
               DO UPDATE SET tier = EXCLUDED.tier, created_at = now()""",
            (version_id, rubric_version, scorer.version_for(rubric), category, tier),
        )
    return tiers


def rescore(conn: psycopg.Connection, version_id: int, rubric_version: str) -> dict[str, str]:
    """Write a version's category scores again from its findings, after a
    finding was withdrawn or restored. Plain code over stored findings, no
    model call. Doesn't commit."""
    return _write_scores(conn, version_id, rubric_version)


def _store(conn, version_id: int, rubric_version: str, ex: Extraction, run_id: int) -> None:
    """A new reading replaces the answer but never the withdrawal columns: a
    finding a person withdrew stays withdrawn when the same version is read
    again (migration 0014)."""
    for f in ex.findings:
        conn.execute(
            """INSERT INTO findings (version_id, run_id, rubric_version, check_id, category, status,
                                     quotes, quotes_verified, verified, explanation, model)
               VALUES (%s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s)
               ON CONFLICT (version_id, rubric_version, check_id) DO UPDATE SET
                 run_id = EXCLUDED.run_id, status = EXCLUDED.status, quotes = EXCLUDED.quotes,
                 quotes_verified = EXCLUDED.quotes_verified, verified = EXCLUDED.verified,
                 explanation = EXCLUDED.explanation, model = EXCLUDED.model,
                 reused_from_version_id = NULL, created_at = now()""",
            (version_id, run_id, rubric_version, f.check_id, f.category, f.status, f.quotes,
             f.quotes_verified, f.verified, f.explanation, ex.model),
        )


def _copy_findings(conn, source_version: int, version_id: int, rubric_version: str) -> None:
    """A withdrawn finding is copied withdrawn: the text is the same, so the
    quote doesn't support it here either."""
    conn.execute(
        """INSERT INTO findings (version_id, run_id, rubric_version, check_id, category, status, quotes,
                                 quotes_verified, verified, explanation, model, provenance,
                                 reused_from_version_id, withdrawn_at, withdrawn_reason, withdrawn_by,
                                 withdrawn_report)
           SELECT %s, run_id, rubric_version, check_id, category, status, quotes, quotes_verified,
                  verified, explanation, model, provenance, version_id, withdrawn_at, withdrawn_reason,
                  withdrawn_by, withdrawn_report
           FROM findings WHERE version_id = %s AND rubric_version = %s
           ON CONFLICT (version_id, rubric_version, check_id) DO NOTHING""",
        (version_id, source_version, rubric_version),
    )


def _reserve(conn, version_id: int, rubric_version: str, model: str) -> tuple[int | None, float]:
    """Check the daily budget and take a place in it in one step. Returns
    (run_id, spent before), run_id None when the budget is reached.

    The check and the reservation happen under one advisory lock, so callers
    running at once (worker threads, a second worker, `cli extract
    --workers`) take turns: each sees what the others reserved. The
    reservation is an extraction_runs row with status 'running' and the
    average cost of a call so far; _record_run replaces it with the real
    numbers when the call returns. A process that dies mid-call leaves its
    reservation in place, which only errs on the side of spending less.
    Commits."""
    from .llm_extract import ALIASES

    conn.commit()  # the lock is per transaction, so start a fresh one
    conn.execute("SELECT pg_advisory_xact_lock(%s)", (_BUDGET_LOCK,))
    spent = spent_last_24h(conn)
    if spent >= DAILY_BUDGET_USD:
        conn.commit()
        return None, spent
    run_id = conn.execute(
        """INSERT INTO extraction_runs (version_id, rubric_version, model, status, cost_usd)
           VALUES (%s, %s, %s, 'running', %s) RETURNING id""",
        (version_id, rubric_version, ALIASES.get(model, model), average_cost(conn)),
    ).fetchone()[0]
    conn.commit()  # releases the lock with the reservation visible to everyone
    return run_id, spent


def _record_run(conn, run_id: int, ex: Extraction) -> None:
    """Replace a reservation with what the call really did and cost."""
    conn.execute(
        """UPDATE extraction_runs SET model = %s, status = %s, stop_reason = %s, input_tokens = %s,
               output_tokens = %s, cache_read_tokens = %s, cost_usd = %s, seconds = %s, error = %s
           WHERE id = %s""",
        (ex.model, ex.status, ex.stop_reason, ex.input_tokens, ex.output_tokens,
         ex.cache_read_tokens, ex.cost_usd, ex.seconds, ex.error, run_id),
    )


def _extract_reserved(conn, run_id: int, text: str, rubric, model: str) -> Extraction:
    """One extraction call against a reservation. If the call itself raises
    (extract() turns API errors into a status, so this is a bug), the
    reservation is marked failed and keeps its estimated cost."""
    try:
        return extract(text, rubric, model)
    except Exception:
        try:
            conn.rollback()
            conn.execute("UPDATE extraction_runs SET status = 'error', error = 'crashed' WHERE id = %s",
                         (run_id,))
            conn.commit()
        except Exception:
            pass  # the reservation stays 'running', which still counts against the budget
        raise


def _held(conn, version_id: int) -> bool:
    row = conn.execute(
        """SELECT d.held_reason IS NOT NULL FROM document_versions v
           JOIN documents d ON d.id = v.document_id WHERE v.id = %s""", (version_id,)).fetchone()
    return bool(row and row[0])


# --- answers that change when the text behind them didn't -----------------------
#
# Two readings of the same text agree on 88% of answers, so reading a changed
# policy again also changes answers about parts nobody edited (Dec 24, 2026:
# 65 answers in 76 documents). Such a change needs a second reading that agrees.

SECOND_READING = os.environ.get("SECOND_READING", "1") == "1"  # 0 turns it off


def _previous_reading(conn, version_id: int, rubric_version: str) -> tuple[int, str] | None:
    """(version, text) of the same document's newest rated version before this one."""
    return conn.execute(
        """SELECT v.id, v.normalized_text
           FROM document_versions me JOIN documents d ON d.id = me.document_id
           JOIN document_versions v ON v.document_id = d.id AND v.id <> me.id
           WHERE me.id = %s AND v.fetched_at <= me.fetched_at
             AND v.fetched_at >= coalesce(d.valid_from, '-infinity'::timestamptz)
             AND EXISTS (SELECT 1 FROM findings f WHERE f.version_id = v.id AND f.rubric_version = %s)
           ORDER BY v.fetched_at DESC, v.id DESC LIMIT 1""",
        (version_id, rubric_version)).fetchone()


def _standing_answers(conn, previous: int, old: str, new: str, rubric) -> dict[str, Finding]:
    """The previous version's answers that hold for the new text as well as
    they did for the old: every quote is still there, checked by the same
    rules as a fresh answer. "Not disclosed" has no quote, so it stands until
    unexplained_flips looks at what the new answer quotes. An answer a person
    withdrew, or that never verified, doesn't stand."""
    rows = conn.execute(
        """SELECT check_id, status, quotes, explanation FROM findings
           WHERE version_id = %s AND rubric_version = %s AND verified AND withdrawn_at IS NULL""",
        (previous, rubric.version)).fetchall()
    raw = [{"check_id": c, "status": s, "quotes": q or [], "explanation": e or ""} for c, s, q, e in rows]
    asked = {r[0] for r in rows}
    return {f.check_id: f for f in check_findings(rubric, raw, new)
            if f.check_id in asked and f.verified and all(f.quotes_verified)
            and not lost_passages(f.quotes, old, new)}


def unexplained_flips(standing: dict[str, Finding], findings: list[Finding], old: str,
                      new: str) -> list[str]:
    """Checks whose answer changed although the text gives no reason to: the
    old answer still stands, and nothing the new one quotes is new. An added
    sentence is a reason even when the old quote is still there ("we do not
    sell your email address" can stay while "we sell call recordings" is
    added), so such an answer goes through."""
    flips = []
    for f in findings:
        before = standing.get(f.check_id)
        if before is None or (f.verified and f.status == before.status):
            continue
        if f.verified:
            quotes = [q for q, ok in zip(f.quotes, f.quotes_verified) if ok]
            if not all(verify_quotes(quotes, old)) or lost_passages(quotes, new, old):
                continue
        elif before.status == NOT_DISCLOSED:
            continue                       # neither answer says anything: nothing to keep
        flips.append(f.check_id)
    return flips


def _keep_answers(conn, previous: int, version_id: int, rubric_version: str,
                  kept: list[Finding]) -> None:
    """Store the previous version's answers for this one. Model, run and
    provenance stay those of the reading that gave the answer; the quotes were
    checked against this version's text. An answer withdrawn while the second
    reading ran is copied withdrawn."""
    for f in kept:
        conn.execute(
            """INSERT INTO findings (version_id, run_id, rubric_version, check_id, category, status,
                                     quotes, quotes_verified, verified, explanation, model, provenance,
                                     withdrawn_at, withdrawn_reason, withdrawn_by, withdrawn_report)
               SELECT %s, run_id, rubric_version, check_id, category, status, %s, %s, true,
                      explanation, model, provenance,
                      withdrawn_at, withdrawn_reason, withdrawn_by, withdrawn_report
               FROM findings WHERE version_id = %s AND rubric_version = %s AND check_id = %s
               ON CONFLICT (version_id, rubric_version, check_id) DO NOTHING""",
            (version_id, f.quotes, f.quotes_verified, previous, rubric_version, f.check_id))


def settle_flips(conn, version_id: int, text: str, rubric, model: str, first: Extraction,
                 cancel=None) -> tuple[int, list[Finding]] | None:
    """Decide the answers `first` changed for no reason in the text: read the
    document once more, and let a change through only if both readings give
    the same verified answer. Returns (previous version, its answers to keep),
    or None when there is nothing to keep.

    A second reading that can't be had (budget, API error, job given up)
    confirms nothing, so the old answers stay: they were read from words that
    are still in the policy. Where the first reading gave the old answer and
    only its quote failed, the old quote is used without paying for a call."""
    previous = _previous_reading(conn, version_id, rubric.version)
    if previous is None:
        return None
    previous_id, old = previous
    standing = _standing_answers(conn, previous_id, old, text, rubric)
    flips = unexplained_flips(standing, first.findings, old, text)
    if not flips:
        return None
    answers = {f.check_id: f for f in first.findings}
    # an unverified answer is never shown, so a second one like it can't confirm it
    open_ = [c for c in flips if answers[c].verified]
    second: dict[str, Finding] = {}
    if open_ and not (cancel is not None and cancel.is_set()):
        run_id, _ = _reserve(conn, version_id, rubric.version, model)   # commits the first run's cost
        if run_id is None:
            log.info("analysis: no budget for a second reading of version %d", version_id, extra=SERVER_ONLY)
        else:
            log.info("analysis: some answers changed though their text didn't, reading it once more")
            try:
                ex = _extract_reserved(conn, run_id, text, rubric, model)
            except Exception:
                # the first reading is paid for and good: don't lose it to this one
                log.exception("analysis: second reading of version %s crashed", version_id, extra=SERVER_ONLY)
            else:
                _record_run(conn, run_id, ex)
                if ex.status == "ok":
                    second = {f.check_id: f for f in ex.findings if f.verified}
    confirmed = [c for c in open_ if c in second and second[c].status == answers[c].status]
    for c in flips:
        log.info("analysis: version %d %s: %s, then %s, second reading %s: %s", version_id, c,
                 standing[c].status, answers[c].status, second[c].status if c in second else "none",
                 "changed" if c in confirmed else "kept", extra=SERVER_ONLY)
    kept = [standing[c] for c in flips if c not in confirmed]
    return (previous_id, kept) if kept else None


def ensure_analyzed(conn: psycopg.Connection, version_id: int, *, force: bool = False,
                    model: str | None = None, rubric_version: str | None = None,
                    cancel=None) -> str:
    """Returns what happened: done-already | reused | analyzed | held | skipped:<why> | failed:<why>.

    `cancel` (a threading.Event) is the worker's way to stop a job it gave
    up on: once set, no new model call starts.

    A newer version of a rated document may take a second call (settle_flips).
    `force` skips that: someone asked for this reading as it comes."""
    rubric_version = rubric_version or RUBRIC_VERSION
    # A held document is the wrong page: rating it would only cost money and
    # put a wrong rating in the database. Checked before anything, force too.
    if _held(conn, version_id):
        return "held"
    if not force and _has_findings(conn, version_id, rubric_version):
        return "done-already"

    source = None if force else _reusable_version(conn, version_id, rubric_version)
    if source is not None:
        _copy_findings(conn, source, version_id, rubric_version)
        _write_scores(conn, version_id, rubric_version)
        conn.commit()
        log.info("analysis: identical text already analyzed (version %d), reused", source)
        return "reused"

    if not extraction_enabled():
        return "skipped:extraction disabled or no API key"
    if cancel is not None and cancel.is_set():
        return "skipped:cancelled"
    model = model or EXTRACTION_MODEL
    run_id, spent = _reserve(conn, version_id, rubric_version, model)
    if run_id is None:
        # Progress lines are public (GET /v1/requests/{id}); amounts stay in the server log.
        log.info("analysis paused: daily limit reached, it will finish later")
        log.info("analysis: daily LLM budget reached ($%.2f of $%.2f), version %d waits",
                 spent, DAILY_BUDGET_USD, version_id, extra=SERVER_ONLY)
        return "skipped:daily budget reached"

    text = conn.execute("SELECT normalized_text FROM document_versions WHERE id = %s",
                        (version_id,)).fetchone()[0]
    rubric = load(rubric_version)
    log.info("analysis: reading the document with %s (%d checks)", model, len(rubric.checks))
    ex = _extract_reserved(conn, run_id, text, rubric, model)
    _record_run(conn, run_id, ex)
    if ex.status != "ok":
        conn.commit()
        log.info("analysis failed, we'll retry")
        log.info("analysis: extraction %s for version %d (%s)", ex.status, version_id, ex.error,
                 extra=SERVER_ONLY)
        return f"failed:{ex.status}"
    kept: list[Finding] = []
    if SECOND_READING and not force:
        settled = settle_flips(conn, version_id, text, rubric, model, ex, cancel)
        if settled is not None:
            previous_id, kept = settled
            keep = {f.check_id for f in kept}
            ex.findings = [f for f in ex.findings if f.check_id not in keep]
            _keep_answers(conn, previous_id, version_id, rubric_version, kept)
    _store(conn, version_id, rubric_version, ex, run_id)
    tiers = _write_scores(conn, version_id, rubric_version)
    conn.commit()
    verified = sum(f.verified and f.status != NOT_DISCLOSED for f in [*ex.findings, *kept])
    log.info("analysis: %d verified findings, headline %s", verified, scorer.headline(tiers))
    log.info("analysis: version %d cost $%.3f", version_id, ex.cost_usd, extra=SERVER_ONLY)
    return "analyzed"


# A document the model failed on is read again at most this many times in
# all: one retry covers a passing API error without paying for a document
# that fails every time (too long, refused).
MAX_ANALYSIS_TRIES = 2
# The hourly backlog pass stops once this share of the daily budget is spent,
# so the rest of the day stays free for sites visitors ask for.
BACKLOG_BUDGET_SHARE = float(os.environ.get("BACKLOG_BUDGET_SHARE", "0.5"))
BACKLOG_BATCH = 20  # documents per hourly pass at most
_BACKLOG_LOCK = 0x1B0C_0011  # one backlog pass at a time across workers (recheck uses ..10)


def worth_trying_sql(version_col: str, *, count_tries: bool = True) -> str:
    """SQL condition: the version in `version_col` can still be read by the
    model. It fits in one call (MAX_DOCUMENT_CHARS; longer text is refused
    before any call) and, with `count_tries`, hasn't used up
    MAX_ANALYSIS_TRIES under the rubric. Takes the named parameters from
    worth_trying_params. Shared by the worker's backlog and `cli extract`, so
    neither spends its slots on documents that can never succeed."""
    cond = (f"(SELECT length(t.normalized_text) FROM document_versions t WHERE t.id = {version_col})"
            " <= %(max_chars)s")
    if count_tries:
        cond += (f" AND (SELECT count(*) FROM extraction_runs r WHERE r.version_id = {version_col}"
                 " AND r.rubric_version = %(rubric)s) < %(tries)s")
    return cond


def worth_trying_params(rubric_version: str | None = None) -> dict:
    from .llm_extract import MAX_DOCUMENT_CHARS

    return {"max_chars": MAX_DOCUMENT_CHARS, "rubric": rubric_version or RUBRIC_VERSION,
            "tries": MAX_ANALYSIS_TRIES}


def pending_versions(conn: psycopg.Connection, domain: str | None = None,
                     limit: int | None = None, rubric_version: str | None = None) -> list[int]:
    """Newest stored version of each document that has never been rated under
    the rubric (no version of it has findings) and hasn't used up its tries,
    oldest first. These are the documents whose analysis was skipped (daily
    budget, extraction off) or failed. A document that was rated and has
    changed since is not one of them: see changed_versions.
    Held documents are never pending, and neither is text too long to read
    (worth_trying_sql). `domain` narrows it to one site."""
    rows = conn.execute(
        f"""WITH latest AS (
               SELECT DISTINCT ON (d.id) v.id AS version_id, d.id AS document_id, v.fetched_at,
                      d.valid_from
               FROM documents d JOIN services s ON s.id = d.service_id
               JOIN document_versions v ON v.document_id = d.id
               WHERE d.held_reason IS NULL
                 AND (%(domain)s::text IS NULL OR s.domain = %(domain)s)
               ORDER BY d.id, v.fetched_at DESC)
           SELECT l.version_id FROM latest l
           WHERE NOT EXISTS (SELECT 1 FROM findings f
                             JOIN document_versions v2 ON v2.id = f.version_id
                             WHERE v2.document_id = l.document_id AND f.rubric_version = %(rubric)s
                               AND v2.fetched_at >= coalesce(l.valid_from, '-infinity'::timestamptz))
             AND {worth_trying_sql("l.version_id")}
           ORDER BY l.fetched_at, l.version_id
           LIMIT %(limit)s""",
        {"domain": domain, "limit": limit, **worth_trying_params(rubric_version)},
    ).fetchall()
    return [r[0] for r in rows]


# --- rated documents that changed -------------------------------------------
#
# A recheck stores a changed policy as a new version and rates nothing, so the
# report keeps the old rating and its old quotes. When the new text no longer
# has a passage the rating quotes, the report shows a receipt the policy
# doesn't contain any more, and that document is read again. Other edits are
# left for a person to decide on (`cli extract`), since most are small.

REREAD_CHANGED = os.environ.get("REREAD_CHANGED", "1") == "1"  # 0 turns it off
# A new version with less than this share of the old one's words is more
# likely a page that didn't load whole (wix.com terms: 16,737 words, then
# 1,255) than a rewrite. Every quote is missing from it, so it would be rated
# on a fragment. A person looks at it instead.
MIN_LENGTH_SHARE = 0.5

# (rated version, newest version, rubric) -> verdict. Versions never change, so
# each pair is read from the database once per process, not every hour.
_verdicts: dict[tuple[int, int, str], str] = {}


def _changed_pairs(conn, rubric_version: str) -> list[tuple[int, int, str, str]]:
    """(rated version, newest version, domain, doc_type) for documents whose
    newest version isn't rated while an older one is, oldest change first.
    The rated version is the one the site shows (db.RATED_FIRST). Left out:
    held documents, versions the model can't read or failed on
    (worth_trying_sql), and documents whose last successful check found an
    earlier text again ('reverted'), because the newest stored version is not
    what the page says now."""
    return conn.execute(
        f"""WITH latest AS (
               SELECT DISTINCT ON (d.id) d.id AS document_id, s.domain, d.doc_type, d.valid_from,
                      v.id AS version_id, v.fetched_at
               FROM documents d JOIN services s ON s.id = d.service_id
               JOIN document_versions v ON v.document_id = d.id
               WHERE d.held_reason IS NULL
               ORDER BY d.id, v.fetched_at DESC, v.id DESC)
           SELECT rated.id, l.version_id, l.domain, l.doc_type
           FROM latest l
           JOIN LATERAL (
               SELECT v.id FROM document_versions v
               WHERE v.document_id = l.document_id AND v.id <> l.version_id
                 AND v.fetched_at >= coalesce(l.valid_from, '-infinity'::timestamptz)
                 AND EXISTS (SELECT 1 FROM findings f WHERE f.version_id = v.id
                             AND f.rubric_version = %(rubric)s)
               ORDER BY v.fetched_at DESC, v.id DESC LIMIT 1) rated ON true
           LEFT JOIN LATERAL (
               SELECT c.outcome FROM document_checks c
               WHERE c.document_id = l.document_id AND c.outcome <> 'failed'
                 AND c.checked_at >= l.fetched_at
               ORDER BY c.checked_at DESC, c.id DESC LIMIT 1) seen ON true
           WHERE NOT EXISTS (SELECT 1 FROM findings f WHERE f.version_id = l.version_id
                             AND f.rubric_version = %(rubric)s)
             AND seen.outcome IS DISTINCT FROM 'reverted'
             AND {worth_trying_sql("l.version_id")}
           ORDER BY l.fetched_at, l.version_id""",
        worth_trying_params(rubric_version),
    ).fetchall()


def _verdict(conn, rated: int, newest: int, rubric_version: str) -> str:
    """'reread' (a quoted passage is gone), 'short' (the new text looks cut
    off) or 'keep' (every quote we could look for is still there)."""
    key = (rated, newest, rubric_version)
    if key not in _verdicts:
        texts = dict(conn.execute(
            "SELECT id, normalized_text FROM document_versions WHERE id = ANY(%s)",
            ([rated, newest],)).fetchall())
        quotes = [q for (qs,) in conn.execute(
            """SELECT quotes FROM findings WHERE version_id = %s AND rubric_version = %s
               AND verified AND withdrawn_at IS NULL""", (rated, rubric_version)) for q in qs or []]
        old, new = texts[rated], texts[newest]
        if not lost_passages(quotes, old, new):
            _verdicts[key] = "keep"
        elif len(new.split()) < len(old.split()) * MIN_LENGTH_SHARE:
            _verdicts[key] = "short"
        else:
            _verdicts[key] = "reread"
    return _verdicts[key]


def changed_versions(conn: psycopg.Connection, rubric_version: str | None = None,
                     ) -> Iterator[tuple[int, str, str, str]]:
    """(newest version, domain, doc_type, 'reread' or 'short') for rated
    documents that lost a passage their rating quotes. One at a time, so a
    caller that stops early hasn't fetched the rest."""
    rubric_version = rubric_version or RUBRIC_VERSION
    for rated, newest, domain, doc_type in _changed_pairs(conn, rubric_version):
        verdict = _verdict(conn, rated, newest, rubric_version)
        if verdict != "keep":
            yield newest, domain, doc_type, verdict


def _backlog(conn) -> Iterator[int]:
    """What the hourly pass reads, in order: documents never rated, then
    rated ones that lost a quoted passage."""
    yield from pending_versions(conn, limit=BACKLOG_BATCH)
    if REREAD_CHANGED:
        for version_id, domain, doc_type, verdict in changed_versions(conn):
            if verdict == "reread":
                log.info("backlog: %s %s lost a passage its rating quotes, reading it again",
                         domain, doc_type)
                yield version_id


def analyze_backlog(stop=None) -> dict[str, int]:
    """One pass over _backlog, at most BACKLOG_BATCH documents, stopping at
    BACKLOG_BUDGET_SHARE of the daily budget. The worker runs it hourly, so a
    site skipped for the budget is rated on a later day without anyone
    asking again, and a rating follows its policy when the policy drops what
    the rating quotes. Returns what happened, counted."""
    from . import db

    counts: dict[str, int] = {}
    if not extraction_enabled():
        return counts
    conn = db.connect()
    try:
        if not conn.execute("SELECT pg_try_advisory_lock(%s)", (_BACKLOG_LOCK,)).fetchone()[0]:
            return counts
        try:
            for version_id in islice(_backlog(conn), BACKLOG_BATCH):
                if stop is not None and stop.is_set():
                    break
                if spent_last_24h(conn) >= DAILY_BUDGET_USD * BACKLOG_BUDGET_SHARE:
                    counts["paused for budget"] = counts.get("paused for budget", 0) + 1
                    break
                try:
                    what = ensure_analyzed(conn, version_id)
                except Exception:
                    conn.rollback()
                    log.exception("backlog: analysis failed for version %s", version_id)
                    what = "failed:error"
                counts[what] = counts.get(what, 0) + 1
                if what.startswith("skipped"):
                    break  # budget reached or extraction turned off: the rest would skip too
            if counts:
                log.info("backlog: %s", counts)
            return counts
        finally:
            conn.execute("SELECT pg_advisory_unlock(%s)", (_BACKLOG_LOCK,))
            conn.commit()
    finally:
        conn.close()


def rebase(conn: psycopg.Connection, version_id: int, from_version: str, to_version: str) -> str:
    """Carry a document's findings from one rubric version to another
    without a new LLM call: the model's answers and quotes are kept, and
    every quote is re-checked under the new rubric's rules (statuses,
    evidence terms), then the document is re-scored. Valid when the new
    rubric keeps the same checks and statuses (calibration changes);
    question changes need a fresh extraction instead."""
    if _has_findings(conn, version_id, to_version):
        return "done-already"
    rows = conn.execute(
        """SELECT check_id, status, quotes, explanation, model, run_id, provenance, reused_from_version_id,
                  withdrawn_at, withdrawn_reason, withdrawn_by, withdrawn_report
           FROM findings WHERE version_id = %s AND rubric_version = %s""",
        (version_id, from_version)).fetchall()
    if not rows:
        return "skipped:no findings to rebase"
    text = conn.execute("SELECT normalized_text FROM document_versions WHERE id = %s",
                        (version_id,)).fetchone()[0]
    rubric = load(to_version)
    raw = [{"check_id": r[0], "status": r[1], "quotes": r[2], "explanation": r[3] or ""} for r in rows]
    meta = {r[0]: r for r in rows}
    for f in check_findings(rubric, raw, text):
        if f.check_id not in meta:
            continue  # the new rubric added a check: needs a real extraction
        # The model's answer is carried over, so a withdrawal of it is too.
        _, _, _, _, model, run_id, provenance, reused_from, *withdrawal = meta[f.check_id]
        conn.execute(
            """INSERT INTO findings (version_id, run_id, rubric_version, check_id, category, status,
                                     quotes, quotes_verified, verified, explanation, model,
                                     provenance, reused_from_version_id, withdrawn_at,
                                     withdrawn_reason, withdrawn_by, withdrawn_report)
               VALUES (%s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s)
               ON CONFLICT (version_id, rubric_version, check_id) DO NOTHING""",
            (version_id, run_id, to_version, f.check_id, f.category, f.status, f.quotes,
             f.quotes_verified, f.verified, f.explanation, model, provenance, reused_from, *withdrawal),
        )
    _write_scores(conn, version_id, to_version)
    conn.commit()
    return "rebased"


def _copy_checks(conn, source_version: int, version_id: int, rubric_version: str,
                 checks: list[str]) -> None:
    """Copy `checks`' findings from an identical document, replacing what the
    target had for them. The answer is replaced; a withdrawal on the target
    stays (it is lifted only by cli unwithdraw)."""
    conn.execute(
        """INSERT INTO findings (version_id, run_id, rubric_version, check_id, category, status, quotes,
                                 quotes_verified, verified, explanation, model, provenance,
                                 reused_from_version_id, withdrawn_at, withdrawn_reason, withdrawn_by,
                                 withdrawn_report)
           SELECT %s, run_id, rubric_version, check_id, category, status, quotes, quotes_verified,
                  verified, explanation, model, provenance, version_id, withdrawn_at, withdrawn_reason,
                  withdrawn_by, withdrawn_report
           FROM findings WHERE version_id = %s AND rubric_version = %s AND check_id = ANY(%s)
           ON CONFLICT (version_id, rubric_version, check_id) DO UPDATE SET
             run_id = EXCLUDED.run_id, status = EXCLUDED.status, quotes = EXCLUDED.quotes,
             quotes_verified = EXCLUDED.quotes_verified, verified = EXCLUDED.verified,
             explanation = EXCLUDED.explanation, model = EXCLUDED.model,
             provenance = EXCLUDED.provenance,
             reused_from_version_id = EXCLUDED.reused_from_version_id, created_at = now()""",
        (version_id, source_version, rubric_version, checks),
    )


def reanalyze_checks(conn: psycopg.Connection, version_ids: list[int], rubric_version: str,
                     checks: list[str], *, model: str | None = None) -> str:
    """Ask the model again about documents with identical text (`version_ids`,
    the first one is read) and keep its new answers for `checks` only. The
    other answers stay as `rebase` carried them over, so a calibration that
    changes one question's answers doesn't also stir every other answer
    (run-to-run consistency is 88%).

    Used when a new rubric version splits or redefines some answers (v0.3:
    AI training split by what is trained on; opt-out guidance on Do Not
    Track). Returns reanalyzed | skipped:<why> | failed:<why>."""
    first = version_ids[0]
    if not _has_findings(conn, first, rubric_version):
        return f"skipped:no {rubric_version} findings yet (run rebase-rubric first)"
    if not extraction_enabled():
        return "skipped:extraction disabled or no API key"
    model = model or EXTRACTION_MODEL
    run_id, _ = _reserve(conn, first, rubric_version, model)
    if run_id is None:
        return "skipped:daily budget reached"

    rubric = load(rubric_version)
    text = conn.execute("SELECT normalized_text FROM document_versions WHERE id = %s", (first,)).fetchone()[0]
    ex = _extract_reserved(conn, run_id, text, rubric, model)
    _record_run(conn, run_id, ex)
    if ex.status != "ok":
        conn.commit()
        return f"failed:{ex.status}"
    ex.findings = [f for f in ex.findings if f.check_id in checks]
    _store(conn, first, rubric_version, ex, run_id)
    _write_scores(conn, first, rubric_version)
    for other in version_ids[1:]:
        if _has_findings(conn, other, rubric_version):
            _copy_checks(conn, first, other, rubric_version, checks)
            _write_scores(conn, other, rubric_version)
    conn.commit()
    return "reanalyzed"


def reanalysis_targets(conn: psycopg.Connection, from_version: str,
                       where: dict[str, list[str]]) -> list[list[int]]:
    """Latest document versions whose `from_version` answer to any check in
    `where` is one of the listed statuses, grouped by identical text (each
    group is read once). Held documents are left out: no paying to re-read
    the wrong page."""
    rows = conn.execute(
        """WITH latest AS (
               SELECT DISTINCT ON (d.id) v.id AS version_id, v.content_hash
               FROM documents d JOIN document_versions v ON v.document_id = d.id
               WHERE d.held_reason IS NULL
               ORDER BY d.id, v.fetched_at DESC)
           SELECT DISTINCT l.version_id, l.content_hash
           FROM latest l JOIN findings f ON f.version_id = l.version_id
           WHERE f.rubric_version = %s AND f.check_id = ANY(%s)
           ORDER BY l.content_hash, l.version_id""",
        (from_version, list(where)),
    ).fetchall()
    wanted = {r[0] for r in conn.execute(
        """SELECT version_id FROM findings
           WHERE rubric_version = %s AND (check_id, status) IN (SELECT * FROM unnest(%s::text[], %s::text[]))""",
        (from_version, [c for c, ss in where.items() for _ in ss], [s for ss in where.values() for s in ss]),
    )}
    groups: dict[str, list[int]] = {}
    for version_id, content_hash in rows:
        if version_id in wanted:
            groups.setdefault(content_hash, []).append(version_id)
    return list(groups.values())


def reread_versions(conn: psycopg.Connection, rubric_version: str) -> set[int]:
    """Document versions the model has already read successfully under
    `rubric_version`. A rebase never writes an extraction run, so any version
    here was read for real (by a reanalysis or a full extraction), and a
    group of identical copies containing one needs no second read."""
    return {r[0] for r in conn.execute(
        "SELECT DISTINCT version_id FROM extraction_runs WHERE rubric_version = %s AND status = 'ok'",
        (rubric_version,))}


def average_cost(conn: psycopg.Connection) -> float:
    """Average cost of a successful extraction so far (USD), for estimates."""
    row = conn.execute("SELECT avg(cost_usd) FROM extraction_runs WHERE status = 'ok' AND cost_usd > 0").fetchone()
    return float(row[0]) if row and row[0] is not None else 0.036
