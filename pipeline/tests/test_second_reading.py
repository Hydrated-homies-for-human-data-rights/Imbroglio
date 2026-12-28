"""A changed answer whose text didn't change needs a second reading that
agrees (analysis.settle_flips). A scripted extractor, no LLM calls."""

import threading

import pytest

from imbroglio import analysis, db
from imbroglio.llm_extract import Extraction, check_findings
from imbroglio.normalize import content_hash

NO_SALE = "We do not sell your personal information."
MONEY = "We may sell some of this information to partners for money."
KEEP = "We retain your data for as long as necessary."
FILLER = " ".join(f"Clause {i} describes how the service works." for i in range(60))
OLD = f"{NO_SALE} {MONEY} {KEEP} {FILLER}"
NEW = f"{OLD} We also updated our postal address."
SELLS, RETENTION = "sells_personal_data", "retention_period"
NO, YES, SILENT = ("no", NO_SALE), ("yes", MONEY), ("not_disclosed", None)
FAKE_QUOTE = "We will never ever sell anything about you."


@pytest.fixture
def script(monkeypatch):
    """Answers to sells_personal_data, one per call; an Extraction or an
    exception in the list is used as it is."""
    answers, calls = [], []

    def fake_extract(text, rubric, model):
        calls.append(text)
        answer = answers.pop(0)
        if isinstance(answer, Exception):
            raise answer
        if isinstance(answer, Extraction):
            return answer
        status, quote = answer
        raw = [{"check_id": SELLS, "status": status, "quotes": [quote] if quote else [],
                "explanation": f"reading {len(calls)}"},
               {"check_id": RETENTION, "status": "vague", "quotes": [KEEP], "explanation": "e"}]
        return Extraction(model, "ok", findings=check_findings(rubric, raw, text), cost_usd=0.04)

    monkeypatch.setattr(analysis, "extract", fake_extract)
    monkeypatch.setenv("ANTHROPIC_API_KEY", "test-key")
    return answers, calls


def _store(conn, text, domain="site.example"):
    sid = db.upsert_service(conn, domain)
    did = db.upsert_document(conn, sid, "privacy", f"https://{domain}/privacy", "link-text")
    vid = db.insert_version(conn, did, content_hash(text), text, "static")
    conn.commit()
    return vid


def _answer(conn, vid, check=SELLS):
    return conn.execute("""SELECT status, verified, explanation FROM findings
                           WHERE version_id = %s AND check_id = %s""", (vid, check)).fetchone()


def _read(conn, script, *answers, new=NEW, **kwargs):
    """Rate OLD with the first answer, then `new` with the rest."""
    script[0][:] = answers
    old = _store(conn, OLD)
    assert analysis.ensure_analyzed(conn, old) == "analyzed"
    vid = _store(conn, new)
    assert analysis.ensure_analyzed(conn, vid, **kwargs) == "analyzed"
    return vid


def test_the_same_answer_costs_one_call(conn, script):
    vid = _read(conn, script, NO, NO)
    assert _answer(conn, vid) == ("no", True, "reading 2")
    assert len(script[1]) == 2


def test_a_flip_the_second_reading_confirms_goes_through(conn, script):
    vid = _read(conn, script, NO, YES, YES)
    assert _answer(conn, vid) == ("yes", True, "reading 2")
    assert script[1] == [OLD, NEW, NEW]


@pytest.mark.parametrize("second", [NO, SILENT, ("yes", FAKE_QUOTE)])
def test_a_flip_the_second_reading_does_not_confirm_is_dropped(conn, script, second):
    vid = _read(conn, script, NO, YES, second)
    assert _answer(conn, vid) == ("no", True, "reading 1")
    assert _answer(conn, vid, RETENTION)[:2] == ("vague", True)      # the rest is the new reading
    tier = conn.execute("SELECT count(*) FROM scores WHERE version_id = %s", (vid,)).fetchone()[0]
    assert tier > 0
    runs = conn.execute("SELECT count(*) FROM extraction_runs WHERE version_id = %s", (vid,)).fetchone()[0]
    assert runs == 2


def test_a_quote_that_left_the_policy_needs_no_second_reading(conn, script):
    vid = _read(conn, script, NO, YES, new=NEW.replace(NO_SALE, "We changed this part."))
    assert _answer(conn, vid)[0] == "yes"
    assert len(script[1]) == 2


def test_an_answer_the_old_reading_missed_is_checked_too(conn, script):
    vid = _read(conn, script, SILENT, YES, SILENT)                   # MONEY was in the old text
    assert _answer(conn, vid) == ("not_disclosed", True, "reading 1")
    assert len(script[1]) == 3


def test_a_new_sentence_answers_a_question_that_had_no_answer(conn, script):
    added = "We sell your personal information to advertisers."
    vid = _read(conn, script, SILENT, ("yes", added), new=f"{NEW} {added}")
    assert _answer(conn, vid)[0] == "yes"
    assert len(script[1]) == 2


@pytest.mark.parametrize("budget", [5, 0.07])
def test_an_added_sentence_changes_the_answer_though_the_old_quote_stays(conn, script, monkeypatch, budget):
    monkeypatch.setattr(analysis, "DAILY_BUDGET_USD", budget)
    added = "We sell call recordings to our partners."
    vid = _read(conn, script, NO, ("yes", added), new=f"{NEW} {added}")
    assert _answer(conn, vid)[0] == "yes"
    assert len(script[1]) == 2


def test_an_answer_withdrawn_during_the_second_reading_stays_withdrawn(conn, script, monkeypatch):
    script[0][:] = [NO, YES, NO]
    old = _store(conn, OLD)
    analysis.ensure_analyzed(conn, old)
    vid, real = _store(conn, NEW), analysis.extract

    def extract(*args):
        if len(script[1]) == 2:                                      # the second reading of NEW
            with db.connect() as other:
                other.execute("""UPDATE findings SET withdrawn_at = now(), withdrawn_reason = 'r',
                                 withdrawn_by = 'g' WHERE version_id = %s AND check_id = %s""", (old, SELLS))
        return real(*args)

    monkeypatch.setattr(analysis, "extract", extract)
    assert analysis.ensure_analyzed(conn, vid) == "analyzed"
    assert conn.execute("SELECT withdrawn_at IS NOT NULL FROM findings WHERE version_id = %s AND check_id = %s",
                        (vid, SELLS)).fetchone()[0]


def test_the_old_quote_is_used_when_only_the_new_quote_fails(conn, script):
    vid = _read(conn, script, NO, ("no", FAKE_QUOTE))
    assert _answer(conn, vid) == ("no", True, "reading 1")
    assert len(script[1]) == 2                                       # nothing to pay for


@pytest.mark.parametrize("second", [Extraction("m", "error", error="api"), RuntimeError("bug")])
def test_a_failed_second_reading_keeps_the_old_answer_and_the_new_rating(conn, script, second):
    vid = _read(conn, script, NO, YES, second)
    assert _answer(conn, vid) == ("no", True, "reading 1")
    assert _answer(conn, vid, RETENTION)[:2] == ("vague", True)


def test_no_budget_for_a_second_reading_keeps_the_old_answer(conn, script, monkeypatch):
    monkeypatch.setattr(analysis, "DAILY_BUDGET_USD", 0.07)          # two calls fit, a third doesn't
    vid = _read(conn, script, NO, YES, YES)
    assert _answer(conn, vid)[0] == "no"
    assert len(script[1]) == 2


def test_a_job_given_up_on_starts_no_second_call(conn, script, monkeypatch):
    cancel = threading.Event()
    script[0][:] = [NO, YES, YES]
    analysis.ensure_analyzed(conn, _store(conn, OLD))
    vid, real = _store(conn, NEW), analysis.extract
    monkeypatch.setattr(analysis, "extract", lambda *a: (real(*a), cancel.set())[0])
    assert analysis.ensure_analyzed(conn, vid, cancel=cancel) == "analyzed"
    assert _answer(conn, vid)[0] == "no"
    assert len(script[1]) == 2


def test_a_withdrawn_answer_is_not_kept(conn, script):
    script[0][:] = [NO, YES]
    old = _store(conn, OLD)
    analysis.ensure_analyzed(conn, old)
    conn.execute("""UPDATE findings SET withdrawn_at = now(), withdrawn_reason = 'r', withdrawn_by = 'g'
                    WHERE version_id = %s AND check_id = %s""", (old, SELLS))
    conn.commit()
    vid = _store(conn, NEW)
    assert analysis.ensure_analyzed(conn, vid) == "analyzed"
    assert _answer(conn, vid)[0] == "yes"
    assert len(script[1]) == 2


def test_force_and_the_switch_skip_it(conn, script, monkeypatch):
    vid = _read(conn, script, NO, YES, force=True)
    assert _answer(conn, vid)[0] == "yes"
    monkeypatch.setattr(analysis, "SECOND_READING", False)
    script[0][:] = [NO]
    vid = _store(conn, NEW + " And our phone number.")
    assert analysis.ensure_analyzed(conn, vid) == "analyzed"
    assert _answer(conn, vid)[0] == "no"
    assert len(script[1]) == 3


def test_a_kept_answer_survives_the_next_change(conn, script):
    _read(conn, script, NO, YES, NO)
    script[0][:] = [YES, NO]
    vid = _store(conn, NEW + " And our phone number.")
    analysis.ensure_analyzed(conn, vid)
    assert _answer(conn, vid) == ("no", True, "reading 1")
