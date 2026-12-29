"""What a policy change said (changes.py) and the change log the website and
the extension read (changelog.py)."""

import time

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

from imbroglio import analysis, changelog, changes, db
from imbroglio.api import router
from imbroglio.normalize import content_hash
from imbroglio.rubric import load

FILLER = " ".join(f"Clause number {i} describes one part of how the service works for people." for i in range(40))
NO_SALE = "We do not sell your personal information to any third party for money."
SALE = "We sell recordings of your support calls to companies that train AI models."
OLD, NEW = f"{NO_SALE} {FILLER}", f"{SALE} {FILLER}"


def _said(old, new, *more):
    d = changes.compare(old, new, *more)
    return d.kind, [(e.old, e.new) for e in d.edits]


def test_a_reworded_sentence_is_matched_with_what_it_replaced():
    old = "We keep your account data for 30 days after you close your account."
    new = "We keep your account data for 90 days after you close your account."
    assert _said(f"{old} {FILLER}", f"{new} {FILLER}") == ("changed", [(old, new)])


def test_unrelated_sentences_are_an_addition_and_a_cut():
    assert _said(OLD, NEW) == ("changed", [(None, SALE), (NO_SALE, None)])


@pytest.mark.parametrize("old, new", [
    ("This policy was last updated on March 3, 2026 and applies to all users.",
     "This policy was last updated on December 9, 2026 and applies to all users."),
    ("Write to our privacy team at privacy@old.example with any questions you have.",
     "Write to our privacy team at [email protected] with any questions you have."),
    ("Read our **cookie** notice to learn how the service uses these small files.",
     "Read our [cookie](/cookies) notice to learn how the service uses these small files."),
    ("Home Products Pricing Blog", "Home Products Pricing Blog Careers Support Contact Sign in"),
])
def test_dates_addresses_markup_and_menus_are_not_changes(old, new):
    assert _said(f"{old}\n{FILLER}", f"{new}\n{FILLER}") == ("nothing said", [])


def test_a_page_that_loaded_half_way_is_not_a_change():
    assert _said(f"{OLD} {FILLER.replace('Clause', 'Section')}", OLD)[0] == "half loaded"


def test_another_page_at_the_same_address_is_not_a_change():
    other = " ".join(f"Recipe {i} needs flour, two eggs and a pinch of salt to work." for i in range(40))
    assert _said(OLD, other)[0] == "another page"


def test_a_sentence_seen_before_or_since_is_not_news():
    assert _said(FILLER, NEW, [NEW], []) == ("nothing said", [])           # it was there already
    assert _said(OLD, FILLER, [], [OLD]) == ("nothing said", [])           # and it came back


def test_topics_come_from_the_words_that_changed():
    same = "We share advertising data with partners"
    assert changes.topics(changes.Edit(f"{same} each week.", f"{same} each month.")) == []
    assert changes.topics(changes.Edit(None, SALE))[:2] == ["ai", "selling"]


def test_the_quoted_sentence_is_about_the_company_not_the_reader():
    rule = "Sell, resell or use the service to train any AI model without our consent."
    assert changes.weight(changes.Edit(None, SALE)) > 4.5 > changes.weight(changes.Edit(None, rule))


@pytest.mark.parametrize("text", [
    "x" * 200_000, "[" * 200_000, "[](" * 66_000, "No. " * 50_000, "a@" * 100_000, ". (" * 66_000,
    "\u00e2" * 200_000, "Jan 1 " * 33_000,
], ids=["one word", "brackets", "links", "abbreviations", "addresses", "openers", "accents", "dates"])
def test_a_hostile_page_cannot_hang_the_worker(text):
    t = time.monotonic()
    changes.compare(f"{OLD}\n{text}", f"{NEW}\n{text}")
    assert time.monotonic() - t < 10


def test_a_full_rewrite_is_not_matched_pair_by_pair():
    old = " ".join(f"Old rule {i} says the service keeps item {i} for a while." for i in range(1500))
    new = " ".join(f"New text {i} explains that people choose option {i} in settings." for i in range(1500))
    t = time.monotonic()
    d = changes.compare(f"{FILLER * 60} {old}", f"{FILLER * 60} {new}")
    assert time.monotonic() - t < 10
    assert all(e.old is None or e.new is None for e in d.edits)


# --- the change log ----------------------------------------------------------------

_app = FastAPI()
_app.include_router(router)
client = TestClient(_app)


@pytest.fixture(autouse=True)
def _fresh_cache():
    changelog.clear_cache()
    yield
    changelog.clear_cache()


def _store(conn, domain, text, doc_type="privacy", event=True):
    sid = db.upsert_service(conn, domain)
    did = db.upsert_document(conn, sid, doc_type, f"https://{domain}/{doc_type}", "link-text")
    before = db.latest_version(conn, did)
    vid = db.insert_version(conn, did, content_hash(text), text, "static")
    if before and event:
        db.insert_change_event(conn, did, before[0], vid)
    conn.commit()
    return did, vid


def _rate(conn, version, status, quote, check="sells_personal_data"):
    rubric = load("v0.3")
    conn.execute(
        """INSERT INTO findings (version_id, rubric_version, check_id, category, status, quotes,
                                 quotes_verified, verified, model)
           VALUES (%s, 'v0.3', %s, %s, %s, %s, %s, true, 'test')""",
        (version, check, rubric.check(check).category, status, [quote], [True]))
    conn.commit()


def _changes(domain=None):
    r = client.get(f"/v1/sites/{domain}/changes" if domain else "/v1/changes")
    assert r.status_code == 200
    return r.json()


def test_a_change_is_listed_once_it_has_been_compared(conn):
    _store(conn, "a.example", OLD)
    assert _changes("a.example") == {"changes": []}
    _store(conn, "a.example", NEW)
    assert _changes("a.example") == {"changes": []}
    assert changelog.refresh(conn) == 1
    assert changelog.refresh(conn) == 0                    # done once
    (c,) = _changes("a.example")["changes"]
    assert (c["domains"], c["type"], c["sentences"]) == (["a.example"], "privacy", 2)
    assert c["edits"][0] == {"old": None, "new": SALE, "topics": ["ai", "selling"]}
    assert c["rating"] is None and c["answers"] == []
    page = _changes()
    assert (page["sites"], page["differed"], len(page["changes"])) == (1, 1, 1)


def test_a_sentence_that_comes_back_takes_the_change_off_the_list(conn):
    _store(conn, "a.example", OLD)
    _store(conn, "a.example", FILLER)
    changelog.refresh(conn)
    assert len(_changes("a.example")["changes"]) == 1
    _store(conn, "a.example", f"{NO_SALE} {FILLER} One more closing sentence that says very little here.")
    assert changelog.refresh(conn) == 2                    # the older event is compared again
    assert [c["edits"][0]["old"] for c in _changes("a.example")["changes"]] == [None]


def test_a_rating_move_needs_its_quote_in_a_changed_sentence(conn, monkeypatch):
    monkeypatch.setattr(analysis, "RUBRIC_VERSION", "v0.3")
    kept = "Clause number 1 describes one part of how the service works for people."
    _, old = _store(conn, "a.example", OLD)
    _, new = _store(conn, "a.example", NEW)
    _rate(conn, old, "no", NO_SALE)
    _rate(conn, new, "sold_for_money", SALE)
    # the same words read two ways: our doing, not theirs
    _rate(conn, old, "no", kept, "trains_ai_on_user_data")
    _rate(conn, new, "private_content", kept, "trains_ai_on_user_data")
    changelog.refresh(conn)
    (c,) = _changes("a.example")["changes"]
    assert [a["question"] for a in c["answers"]] == [load("v0.3").check("sells_personal_data").question]
    assert c["edits"][0]["new"] == SALE
    was, now = c["rating"]["was"], c["rating"]["now"]
    assert (was["tier"], now["tier"]) == ("EXTENSIVE", "SEVERE")     # "before" keeps today's AI answer
    assert now["score"] < was["score"]


def test_held_and_wrong_pages_are_left_out(conn):
    _store(conn, "a.example", OLD)
    _store(conn, "a.example", NEW)
    changelog.refresh(conn)
    db.hold_document(conn, "a.example", "privacy", "wrong page")
    assert _changes("a.example") == {"changes": []}
    _store(conn, "a.example", f"{NEW} A later sentence that was added after the hold was lifted.")
    changelog.refresh(conn)
    assert _changes("a.example") == {"changes": []}        # the event starts at the wrong page


def test_sites_that_share_a_document_are_one_entry(conn):
    for d in ("a.example", "b.example"):
        _store(conn, d, OLD)
        _store(conn, d, NEW)
    changelog.refresh(conn)
    page = _changes()
    assert page["sites"] == 2
    assert [sorted(c["domains"]) for c in page["changes"]] == [["a.example", "b.example"]]


def test_one_bad_document_does_not_stop_the_rest(conn, monkeypatch):
    for d in ("a.example", "b.example"):
        _store(conn, d, OLD if d[0] == "a" else OLD + " The bad one has this extra sentence in it here.")
        _store(conn, d, NEW if d[0] == "a" else NEW + " The bad one has this extra sentence in it here.")
    real = changes.compare

    def compare(old, new, *rest):
        if "bad one" in new:
            raise ValueError("boom")
        return real(old, new, *rest)

    monkeypatch.setattr(changes, "compare", compare)
    assert changelog.refresh(conn) == 1
    assert len(_changes()["changes"]) == 1


def test_addresses_are_checked_and_unknown_sites_are_empty(conn):
    assert client.get("/v1/sites/not a domain/changes").status_code == 400
    assert _changes("never-seen.example") == {"changes": []}
    assert _changes() == {"since": None, "sites": 0, "differed": 0, "changes": []}
