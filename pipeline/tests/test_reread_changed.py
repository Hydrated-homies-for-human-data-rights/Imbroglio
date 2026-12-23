"""Changed policies: which rated documents the backlog reads again, and what
it leaves alone. A fake extractor, no LLM calls."""

import pytest

from imbroglio import analysis, cli, db
from imbroglio.llm_extract import Extraction, check_findings
from imbroglio.normalize import content_hash
from imbroglio.verify import lost_passages

NO_SALE = "We do not sell your personal information."
TRAINS = "We use your content to train our machine learning models."
FILLER = " ".join(f"Clause {i} describes how the service works." for i in range(60))
RATED = f"{NO_SALE} {TRAINS} {FILLER}"
DROPPED = f"We sell call recordings to our partners. {TRAINS} {FILLER}"   # NO_SALE is gone
EDITED = f"{RATED} We also updated our postal address."                   # both quotes still there


def _store(conn, domain, text, doc_type="privacy"):
    sid = db.upsert_service(conn, domain)
    did = db.upsert_document(conn, sid, doc_type, f"https://{domain}/{doc_type}", "link-text")
    vid = db.insert_version(conn, did, content_hash(text), text, "static")
    conn.commit()
    return vid


@pytest.fixture
def calls(monkeypatch):
    seen = []

    def fake_extract(text, rubric, model):
        seen.append(text)
        raw = [{"check_id": check, "status": status, "quotes": [quote], "explanation": "e"}
               for check, status, quote in (("sells_personal_data", "no", NO_SALE),
                                            ("trains_ai_on_user_data", "yes", TRAINS)) if quote in text]
        return Extraction(model, "ok", findings=check_findings(rubric, raw, text), cost_usd=0.04)

    monkeypatch.setattr(analysis, "extract", fake_extract)
    monkeypatch.setenv("ANTHROPIC_API_KEY", "test-key")
    monkeypatch.setattr(analysis, "_verdicts", {})
    return seen


def _changed(conn, domain, new, old=RATED):
    """A rated document with a newer version. Returns (rated, newest)."""
    rated = _store(conn, domain, old)
    assert analysis.ensure_analyzed(conn, rated) in ("analyzed", "reused")
    return rated, _store(conn, domain, new)


def _waiting(conn):
    return [(v, verdict) for v, _, _, verdict in analysis.changed_versions(conn)]


def test_a_dropped_quote_is_read_again_and_the_site_shows_the_new_rating(conn, calls):
    rated, newest = _changed(conn, "dropped.example", DROPPED)
    assert _waiting(conn) == [(newest, "reread")]
    assert db.rated_version(conn, "dropped.example", "privacy", analysis.RUBRIC_VERSION) == rated
    assert analysis.analyze_backlog() == {"analyzed": 1}
    assert calls == [RATED, DROPPED]
    assert db.rated_version(conn, "dropped.example", "privacy", analysis.RUBRIC_VERSION) == newest
    assert _waiting(conn) == []
    assert analysis.analyze_backlog() == {}                       # paid for once


def test_an_edit_that_keeps_the_quotes_is_left_alone(conn, calls):
    _changed(conn, "edited.example", EDITED)
    assert _waiting(conn) == []
    assert analysis.analyze_backlog() == {}
    assert calls == [RATED]


def test_text_that_looks_cut_off_is_not_rated(conn, calls):
    _, newest = _changed(conn, "cut.example", "Terms of use. This page describes the service.")
    assert _waiting(conn) == [(newest, "short")]
    assert analysis.analyze_backlog() == {}
    assert calls == [RATED]


def test_a_page_that_went_back_to_its_old_text_is_not_read(conn, calls):
    rated, newest = _changed(conn, "flip.example", DROPPED)

    def check(outcome, version):
        conn.execute("""INSERT INTO document_checks (document_id, outcome, version_id, checked_at)
                        SELECT document_id, %s, %s, clock_timestamp() FROM document_versions WHERE id = %s""",
                     (outcome, version, newest))
        conn.commit()

    check("reverted", rated)
    check("failed", None)                                         # says nothing about the text
    assert _waiting(conn) == []
    check("unchanged", newest)                                    # and forward again
    assert _waiting(conn) == [(newest, "reread")]


def test_held_and_worn_out_documents_are_not_read(conn, calls):
    _, held = _changed(conn, "held.example", DROPPED)
    _, tried = _changed(conn, "tried.example", DROPPED + " More.")
    conn.execute("""UPDATE documents SET held_reason = 'wrong page'
                    WHERE id = (SELECT document_id FROM document_versions WHERE id = %s)""", (held,))
    for _ in range(analysis.MAX_ANALYSIS_TRIES):
        conn.execute("""INSERT INTO extraction_runs (version_id, rubric_version, model, status, cost_usd)
                        VALUES (%s, %s, 'test', 'error', 0)""", (tried, analysis.RUBRIC_VERSION))
    conn.commit()
    assert _waiting(conn) == []


def test_a_withdrawn_quote_does_not_count(conn, calls):
    rated, _ = _changed(conn, "withdrawn.example", DROPPED)
    conn.execute("""UPDATE findings SET withdrawn_at = now(), withdrawn_reason = 'r', withdrawn_by = 'g'
                    WHERE version_id = %s AND check_id = 'sells_personal_data'""", (rated,))
    conn.commit()
    assert _waiting(conn) == []


def test_unrated_documents_come_first_and_both_share_the_budget(conn, calls, monkeypatch):
    _, changed = _changed(conn, "changed.example", DROPPED)
    fresh = _store(conn, "fresh.example", RATED + " fresh")
    assert analysis.pending_versions(conn) == [fresh]
    assert list(analysis._backlog(conn)) == [fresh, changed]
    # $0.04 is spent and the share is $0.05: one more call, then stop
    monkeypatch.setattr(analysis, "DAILY_BUDGET_USD", 0.10)
    monkeypatch.setattr(analysis, "BACKLOG_BUDGET_SHARE", 0.5)
    assert analysis.analyze_backlog() == {"analyzed": 1, "paused for budget": 1}
    assert calls[-1] == RATED + " fresh"
    assert _waiting(conn) == [(changed, "reread")]


def test_one_pass_reads_at_most_a_batch(conn, calls, monkeypatch):
    monkeypatch.setattr(analysis, "BACKLOG_BATCH", 2)
    for i in range(3):
        _changed(conn, f"s{i}.example", f"{DROPPED} {i}")
    assert analysis.analyze_backlog() == {"analyzed": 2}
    assert len(_waiting(conn)) == 1


def test_it_can_be_turned_off(conn, calls, monkeypatch):
    _changed(conn, "off.example", DROPPED)
    monkeypatch.setattr(analysis, "REREAD_CHANGED", False)
    assert analysis.analyze_backlog() == {}


def test_texts_are_compared_once_per_process(conn, calls, monkeypatch):
    _changed(conn, "once.example", EDITED)
    compared = []
    monkeypatch.setattr(analysis, "lost_passages", lambda *a: compared.append(a) or [])
    for _ in range(3):
        assert _waiting(conn) == []
    assert len(compared) == 1


def test_changed_command_lists_without_changing_anything(conn, calls, monkeypatch, capsys):
    _changed(conn, "dropped.example", DROPPED)
    _changed(conn, "cut.example", "Terms of use. This page describes the service.")
    monkeypatch.setattr("sys.argv", ["imbroglio", "changed"])
    assert cli.main() == 0
    out = capsys.readouterr().out
    assert "dropped.example" in out and "check the page" in out
    assert "1 waiting to be read again, 1 to check by hand" in out
    assert calls == [RATED]


# --- lost_passages, no database ----------------------------------------------

@pytest.mark.parametrize("quote, old, new, lost", [
    ("We never sell your data.", "We never sell your data.", "WE NEVER  sell “your” data", False),
    ("We never sell your data.", "We never sell your data.", "We sell your data.", True),
    ("We never sell your data.", "Something else entirely here.", "And now this.", False),  # never verbatim
    ("your data", "We sell your data.", "We do not.", False),                               # too short to act on
    ("we collect your email address ... and your home address too",
     "we collect your email address, phone and your home address too",
     "we collect your email address, phone and nothing more", True),
    ("We donâ€™t sell your data", "We donâ€™t sell your data", "We don’t sell your data", False),
    ("Мы не продаём ваши данные", "Мы не продаём ваши данные.", "Мы продаём ваши данные.", True),
    ("share it with our partner", "we share it with our partner", "we share it with our partners", True),
])
def test_lost_passages(quote, old, new, lost):
    assert bool(lost_passages([quote], old, new)) is lost
