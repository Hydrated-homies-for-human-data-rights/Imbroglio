"""GET /v1/sites/{domain}: one test per state the endpoint can report."""

from fastapi import FastAPI
from fastapi.testclient import TestClient

from imbroglio import db, jobs
from imbroglio.api import router
from imbroglio.normalize import content_hash

app = FastAPI()
app.include_router(router)
client = TestClient(app)


def _store(conn, domain, doc_type="privacy", text="We collect personal data. " * 80):
    service_id = db.upsert_service(conn, domain)
    doc_id = db.upsert_document(conn, service_id, doc_type, f"https://{domain}/{doc_type}", "link-text")
    db.insert_version(conn, doc_id, content_hash(text), text, "static")
    conn.commit()


def test_unknown_site_is_200_not_404(conn):
    r = client.get("/v1/sites/never-seen.example")
    assert r.status_code == 200
    assert r.json()["state"] == "unknown"
    assert r.json()["missing"] == ["privacy", "terms"]


def test_ready_site_with_documents(conn):
    _store(conn, "notion.so")
    body = client.get("/v1/sites/www.Notion.so").json()  # case and www. are normalized
    assert body["domain"] == "notion.so" and body["state"] == "ready"
    assert [d["type"] for d in body["documents"]] == ["privacy"]
    assert body["missing"] == ["terms"]
    assert body["documents"][0]["versions_stored"] == 1
    assert body["scorecard"] is None


def test_documents_say_when_they_were_last_checked_not_just_first_stored(conn):
    _store(conn, "checked.example")
    conn.execute("UPDATE document_versions SET fetched_at = now() - interval '20 days'")
    doc_id = conn.execute("SELECT id FROM documents").fetchone()[0]
    conn.execute("INSERT INTO document_checks (document_id, outcome, checked_at) "
                 "VALUES (%s, 'unchanged', now() - interval '2 days')", (doc_id,))
    conn.execute("INSERT INTO document_checks (document_id, outcome, checked_at) "
                 "VALUES (%s, 'failed', now())", (doc_id,))   # a failed check didn't read it
    conn.commit()
    doc = client.get("/v1/sites/checked.example").json()["documents"][0]
    assert doc["checked_at"] > doc["fetched_at"]
    assert conn.execute("SELECT %s::timestamptz < now() - interval '1 day'",
                        (doc["checked_at"],)).fetchone()[0]


def test_queued_then_analyzing(conn):
    rid, _, _, public_id = jobs.enqueue(conn, "new.example")
    body = client.get("/v1/sites/new.example").json()
    assert body["state"] == "queued" and body["pending_request"]["id"] == public_id
    jobs.claim(conn, "w")
    jobs.progress(conn, rid, "fetching homepage")
    body = client.get("/v1/sites/new.example").json()
    assert body["state"] == "analyzing"
    assert body["pending_request"]["stage"] == "fetching homepage"


def test_no_policy_found_after_failed_attempt(conn):
    db.insert_attempt(conn, None, "bare.example", "privacy", False, "failed",
                      None, None, None, 0, "only 404s", 3.0)
    conn.commit()
    body = client.get("/v1/sites/bare.example").json()
    assert body["state"] == "no_policy_found" and body["checked_at"]


def test_etag_gives_304_until_something_changes(conn):
    _store(conn, "etag.example")
    first = client.get("/v1/sites/etag.example")
    etag = first.headers["etag"]
    assert "max-age" in first.headers["cache-control"]
    again = client.get("/v1/sites/etag.example", headers={"If-None-Match": etag})
    assert again.status_code == 304
    _store(conn, "etag.example", text="A different policy text entirely. " * 80)  # new version
    changed = client.get("/v1/sites/etag.example", headers={"If-None-Match": etag})
    assert changed.status_code == 200 and changed.headers["etag"] != etag


def test_rejects_non_domain():
    assert client.get("/v1/sites/127.0.0.1").status_code == 400


# --- POST /v1/requests, GET /v1/requests/{id} ---

import hashlib

import pytest

from imbroglio import api


@pytest.fixture(autouse=True)
def fresh_limits(monkeypatch):
    monkeypatch.setattr(api, "_limiter", api._RateLimiter(api.REQUESTS_PER_HOUR))
    monkeypatch.setattr(api, "_lookup_limiter", api._RateLimiter(api.LOOKUPS_PER_HOUR))


def test_request_lifecycle(conn):
    r = client.post("/v1/requests", json={"domain": "Brand-New.example"})
    assert r.status_code == 202
    body = r.json()
    assert body["domain"] == "brand-new.example" and body["status"] == "queued" and body["created"]
    assert body["status_url"] == f"/v1/requests/{body['request_id']}"
    job = client.get(body["status_url"]).json()
    assert job["status"] == "queued" and job["progress"] == [] and job["id"] == body["request_id"]
    # a second request joins the same job instead of queueing a duplicate
    again = client.post("/v1/requests", json={"domain": "brand-new.example"}).json()
    assert again["request_id"] == body["request_id"] and not again["created"]


def _rate(conn, domain):
    """Give the site's stored document a finding, as a finished analysis would."""
    from imbroglio.analysis import RUBRIC_VERSION
    vid = conn.execute("""SELECT v.id FROM document_versions v JOIN documents d ON d.id = v.document_id
                          JOIN services s ON s.id = d.service_id WHERE s.domain = %s""",
                       (domain,)).fetchone()[0]
    conn.execute("""INSERT INTO findings (version_id, rubric_version, check_id, category, status,
                                          quotes, quotes_verified, verified, explanation, model)
                    VALUES (%s, %s, 'sells_personal_data', 'selling_sharing', 'no', '{}', '{}',
                            false, '', 'test')""", (vid, RUBRIC_VERSION))
    conn.commit()


def test_cached_site_is_not_requeued_unless_refresh(conn):
    _store(conn, "cached.example")
    _rate(conn, "cached.example")
    r = client.post("/v1/requests", json={"domain": "cached.example"})
    assert r.status_code == 200 and r.json()["status"] == "already_available"
    r = client.post("/v1/requests", json={"domain": "cached.example", "refresh": True})
    assert r.status_code == 202 and r.json()["status"] == "queued"


def test_stored_but_never_rated_site_is_queued_again(conn, monkeypatch):
    # The day's analysis budget ran out when it was crawled; asking again
    # must give the analysis another go instead of "already available".
    monkeypatch.setenv("EXTRACTION_ENABLED", "1")
    _store(conn, "unrated.example")
    r = client.post("/v1/requests", json={"domain": "unrated.example"})
    assert r.status_code == 202 and r.json()["status"] == "queued"
    monkeypatch.setenv("EXTRACTION_ENABLED", "0")
    _store(conn, "off.example")
    r = client.post("/v1/requests", json={"domain": "off.example"})
    assert r.status_code == 200 and r.json()["status"] == "already_available"


def test_subdomains_share_one_daily_limit(conn, monkeypatch):
    monkeypatch.setattr(api, "SITE_REQUESTS_PER_DAY", 2)
    assert client.post("/v1/requests", json={"domain": "a1.evil.example"}).status_code == 202
    assert client.post("/v1/requests", json={"domain": "a2.evil.example"}).status_code == 202
    r = client.post("/v1/requests", json={"domain": "a3.evil.example"})
    assert r.status_code == 429 and "evil.example" in r.json()["error"]
    assert client.post("/v1/requests", json={"domain": "evil.example"}).status_code == 429
    # joining a request already in the queue isn't a new one
    assert client.post("/v1/requests", json={"domain": "a1.evil.example"}).status_code == 202
    # other sites are unaffected, including one whose name merely ends the same way
    assert client.post("/v1/requests", json={"domain": "notevil.example"}).status_code == 202


def test_per_client_rate_limit(conn, monkeypatch):
    monkeypatch.setattr(api, "_limiter", api._RateLimiter(2))
    for i in range(2):
        assert client.post("/v1/requests", json={"domain": f"site{i}.example"}).status_code == 202
    r = client.post("/v1/requests", json={"domain": "site9.example"})
    assert r.status_code == 429 and "Retry-After" in r.headers


def test_daily_cap(conn, monkeypatch):
    monkeypatch.setattr(api, "DAILY_REQUEST_CAP", 1)
    assert client.post("/v1/requests", json={"domain": "one.example"}).status_code == 202
    assert client.post("/v1/requests", json={"domain": "two.example"}).status_code == 429


def test_unknown_request_404(conn):
    assert client.get("/v1/requests/999999").status_code == 404
    assert client.get("/v1/requests/00000000-0000-0000-0000-000000000000").status_code == 404


def test_request_ids_cannot_be_walked(conn):
    """The serial id behind a request never works as its address: only the
    random id POST /v1/requests handed out does."""
    body = client.post("/v1/requests", json={"domain": "someone-else.example"}).json()
    serial = conn.execute("SELECT id FROM analysis_requests WHERE domain = %s",
                          ("someone-else.example",)).fetchone()[0]
    assert client.get(f"/v1/requests/{serial}").status_code == 404
    assert client.get(f"/v1/requests/{body['request_id']}").status_code == 200
    assert str(serial) != body["request_id"]


# --- GET /v1/lookup/{prefix} ---

def test_lookup_by_hash_prefix_never_returns_domain(conn):
    _store(conn, "private.example")
    _store(conn, "private.example", doc_type="terms", text="By using you agree to these terms. " * 60)
    full = hashlib.sha256(b"private.example").hexdigest()
    body = client.get(f"/v1/lookup/{full[:5]}").json()
    match = [s for s in body["sites"] if s["hash"] == full]
    assert match and match[0]["documents"] == ["privacy", "terms"]
    assert "private.example" not in str(body)  # the server only deals in hashes


def test_lookup_validates_prefix(conn):
    for bad in ("ab", "ZZZZ", "abcd1234ef", "not-hex!"):
        assert client.get(f"/v1/lookup/{bad}").status_code == 400
    assert client.get("/v1/lookup/0000").json()["sites"] == []
    # the extension sends 3 characters since 1.0
    assert client.get("/v1/lookup/abc").json()["sites"] == []


def test_lookup_rate_limit_is_per_visitor(conn, monkeypatch):
    monkeypatch.setattr(api, "_lookup_limiter", api._RateLimiter(2))
    monkeypatch.setattr(api, "WEB_CLIENT_KEY", "k" * 32)

    def visitor(ip):
        return {"X-Imbroglio-Web-Key": "k" * 32, "X-Imbroglio-Visitor-IP": ip}

    assert client.get("/v1/lookup/0000", headers=visitor("1.1.1.1")).status_code == 200
    assert client.get("/v1/lookup/0001", headers=visitor("1.1.1.1")).status_code == 200
    r = client.get("/v1/lookup/0002", headers=visitor("1.1.1.1"))
    assert r.status_code == 429 and "Retry-After" in r.headers
    # another visitor coming through the same website server has their own limit
    assert client.get("/v1/lookup/0002", headers=visitor("2.2.2.2")).status_code == 200
    # a bad prefix is rejected before it counts
    assert client.get("/v1/lookup/zz", headers=visitor("2.2.2.2")).status_code == 400
    assert client.get("/v1/lookup/0003", headers=visitor("2.2.2.2")).status_code == 200


# --- M3: negative caching and identical-text detection ---

def _failed_attempt(conn, domain, days_ago=0):
    db.insert_attempt(conn, None, domain, "privacy", False, "failed", None, None, None,
                      0, "only 404s", 3.0)
    conn.execute("UPDATE crawl_attempts SET attempted_at = now() - make_interval(days => %s) "
                 "WHERE domain = %s", (days_ago, domain))
    conn.commit()


def test_recent_no_policy_answered_from_cache(conn):
    _failed_attempt(conn, "nopolicy.example", days_ago=1)
    r = client.post("/v1/requests", json={"domain": "nopolicy.example"})
    assert r.status_code == 200
    body = r.json()
    assert body["status"] == "no_policy_found" and body["recheck_after"] and not body["created"]
    site = client.get("/v1/sites/nopolicy.example").json()
    assert site["state"] == "no_policy_found" and site["recheck_after"]
    # refresh still forces a crawl
    assert client.post("/v1/requests", json={"domain": "nopolicy.example", "refresh": True}).status_code == 202


def test_old_no_policy_result_is_rechecked(conn):
    _failed_attempt(conn, "stale.example", days_ago=30)
    # the site page doesn't offer a "look again after" date that has passed
    site = client.get("/v1/sites/stale.example").json()
    assert site["state"] == "no_policy_found" and site["recheck_after"] is None
    assert client.post("/v1/requests", json={"domain": "stale.example"}).status_code == 202


def test_shared_with_counts_identical_documents(conn):
    text = "Generated privacy policy. We collect personal data and use cookies. " * 40
    for d in ("a-shop.example", "b-shop.example", "c-shop.example"):
        _store(conn, d, text=text)
    _store(conn, "unique.example", text="Our own custom policy about personal data. " * 40)
    docs = client.get("/v1/sites/a-shop.example").json()["documents"]
    assert docs[0]["shared_with"] == 2
    assert client.get("/v1/sites/unique.example").json()["documents"][0]["shared_with"] == 0


def test_lookup_carries_when_a_policy_last_changed(conn):
    _store(conn, "moving.example", text="Version one of the policy. " * 80)
    h = db.domain_hash("moving.example")
    entry = next(s for s in client.get(f"/v1/lookup/{h[:5]}").json()["sites"] if s["hash"] == h)
    assert entry["changed_at"] is None  # one version, never changed

    doc_id, old_version = conn.execute(
        """SELECT d.id, v.id FROM documents d JOIN document_versions v ON v.document_id = d.id
           JOIN services s ON s.id = d.service_id WHERE s.domain = 'moving.example'""").fetchone()
    _store(conn, "moving.example", text="Version two of the policy. " * 80)
    new_version = conn.execute(
        "SELECT id FROM document_versions WHERE document_id = %s ORDER BY id DESC LIMIT 1", (doc_id,)).fetchone()[0]
    db.insert_change_event(conn, doc_id, old_version, new_version)
    conn.commit()
    entry = next(s for s in client.get(f"/v1/lookup/{h[:5]}").json()["sites"] if s["hash"] == h)
    assert entry["changed_at"] is None      # not compared yet: it may be nothing
    conn.execute("UPDATE change_events SET kind = 'nothing said'")
    conn.commit()
    entry = next(s for s in client.get(f"/v1/lookup/{h[:5]}").json()["sites"] if s["hash"] == h)
    assert entry["changed_at"] is None      # a new date or menu is no reason to alert anyone
    conn.execute("UPDATE change_events SET kind = 'changed'")
    conn.commit()
    entry = next(s for s in client.get(f"/v1/lookup/{h[:5]}").json()["sites"] if s["hash"] == h)
    assert entry["changed_at"] is not None
