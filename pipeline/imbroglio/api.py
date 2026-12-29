"""Public read API, version 1 (design spec: Public Read API, F2/F3/F8).

The same endpoints serve the website, the browser extension, and outside
researchers. Responses only ever read precomputed data: no request here
fetches a website or runs a model.

    GET  /v1/sites/{domain}     everything we know about one site
    POST /v1/requests           ask for a site to be analyzed (rate limited)
    GET  /v1/requests/{id}      follow an analysis while it runs
    GET  /v1/lookup/{prefix}    privacy-preserving lookup by hash prefix
    GET  /v1/changes            what policies changed, sentence by sentence
    GET  /v1/sites/{domain}/changes   the same for one site
    GET  /v1/search?q=          find sites by name or domain, typos allowed
    GET  /v1/learn              what users can do about each kind of finding
    GET  /v1/rubric             the published rubric and scoring rules
    POST /v1/reports            report a wrong rating, quote, or document (rate limited)
"""

from __future__ import annotations

import hashlib
import ipaddress
import json
import os
import re
import secrets
import threading
import time
from collections import defaultdict, deque
from datetime import datetime, timedelta, timezone
from typing import Literal

from fastapi import APIRouter, Request, Response
from fastapi.responses import JSONResponse
from pydantic import BaseModel, Field

from . import db, failure, jobs, scorer
from .advice import Advice, load as load_advice
from .rubric import NOT_DISCLOSED, load as load_rubric
from .batch import clean_domain
from .locate import same_site_link, site_of

# The website shows this one as is when a pasted policy link is on another site.
POLICY_LINK_ERROR = "The policy link has to be on the site itself."

# Abuse limits for the only write path. Every accepted request can cost a
# crawl (and, once extraction exists, LLM tokens), so both a per-client rate
# and a global daily ceiling apply.
REQUESTS_PER_HOUR = int(os.environ.get("REQUESTS_PER_HOUR", "30"))
DAILY_REQUEST_CAP = int(os.environ.get("DAILY_REQUEST_CAP", "300"))
# One visitor's share of the day, so a single person can't use up DAILY_REQUEST_CAP
# (and with it the day's analysis budget) for everyone else.
REQUESTS_PER_DAY = int(os.environ.get("REQUESTS_PER_DAY", "60"))
# New requests per registrable domain per 24 hours, all clients. Subdomains
# are separate sites to us (a1.evil.com, a2.evil.com, ...), so without this
# one domain owner could mint paid analyses without end. Real sites have a
# handful of subdomains worth asking about.
SITE_REQUESTS_PER_DAY = int(os.environ.get("SITE_REQUESTS_PER_DAY", "10"))
PUBLIC_SOURCES = ("web", "api", "extension")
# Lookups only read, but each one is a database query, so a client sweeping
# hash prefixes gets cut off too. An extension user opens the popup a few
# times an hour; 600 leaves plenty of room.
LOOKUPS_PER_HOUR = int(os.environ.get("LOOKUPS_PER_HOUR", "600"))
# Problem reports are the other write path. Each one costs nothing to store
# but a person reads every one, so the limits are tight: a reader has a
# handful of things to say about a site, not dozens, and the daily cap keeps
# a flood from burying the real reports.
REPORTS_PER_HOUR = int(os.environ.get("REPORTS_PER_HOUR", "5"))
REPORTS_PER_DAY = int(os.environ.get("REPORTS_PER_DAY", "200"))

# "No policy found" is itself a result (design goal 4) and is remembered:
# re-requesting such a site within this window answers from the database
# instead of crawling it again. `refresh` overrides.
NEGATIVE_TTL_DAYS = int(os.environ.get("NEGATIVE_TTL_DAYS", "7"))

router = APIRouter(prefix="/v1", tags=["v1"])

SiteState = Literal["unknown", "queued", "analyzing", "ready", "no_policy_found"]
CACHE_SECONDS = 30  # short: a site can go from queued to ready within a minute


class Document(BaseModel):
    type: Literal["privacy", "terms"]
    url: str
    discovered_via: str | None
    fetch_method: str | None
    version_id: int
    content_hash: str
    chars: int
    fetched_at: datetime
    versions_stored: int
    changes_detected: int
    checked_at: datetime | None = Field(
        None, description="When we last read the document at its address: the newest stored "
                          "version or the newest recheck that could read it, whichever is later. "
                          "`fetched_at` is when the shown version was first stored.")
    shared_with: int = Field(
        description="Other sites whose current document is word-for-word identical. "
                    "Common for policy generators and for one company running several "
                    "domains; analysis of identical text is reused.")


class PendingRequest(BaseModel):
    id: str = Field(description="The request's public id, for GET /v1/requests/{id}")
    status: Literal["queued", "running"]
    stage: str | None
    queue_ahead: int
    requested_at: datetime


class AdviceStep(BaseModel):
    text: str
    link: str | None


class WhatYouCanDo(BaseModel):
    title: str
    why: str
    steps: list[AdviceStep]
    learn_anchor: str = Field(description="Anchor for the website's learn page: /learn#<anchor>")


class Evidence(BaseModel):
    check_id: str
    question: str
    status: str
    meaning: str
    plain: str | None = Field(None, description="What the answer means for the reader, in plain words "
                                                "(rubric v1.0 on); show this when present")
    exposure: int = Field(description="0 = LIMITED … 3 = SEVERE: how much this practice exposes the user")
    concern: Literal["severe", "high", "medium", "info"] | None = Field(
        None, description="Scorer s2: info = the practice is reported but not rated; null = protective")
    quotes: list[str] = Field(description="Only quotes confirmed word-for-word in the stored document")
    explanation: str | None
    document: Literal["privacy", "terms"]
    provenance: Literal["machine", "human", "agreed"]
    model: str
    reused: bool = Field(description="Copied from an identical document instead of a new analysis")
    what_you_can_do: WhatYouCanDo | None = Field(
        None, description="Practical steps for this finding; null when the practice needs no action")


class CategoryScore(BaseModel):
    key: str
    name: str
    tier: Literal["LIMITED", "MODERATE", "EXTENSIVE", "SEVERE", "NOT_DISCLOSED", "INFO"]
    findings: list[Evidence]


class ScoreDeduction(BaseModel):
    check_id: str
    category: str = Field(description="Category key, to link the deduction to its evidence")
    status: str
    meaning: str
    plain: str | None = Field(None, description="The answer in plain words, when the rubric has them")
    points: int = Field(description="Points this answer takes off the score")


class SiteScore(BaseModel):
    """The overall rating as a number (scorer.SCORE_RULE_S1/S2): 100 minus
    the deductions, kept inside the rating's range."""
    value: int = Field(description="0-100, higher is better")
    starts_at: int
    deductions: list[ScoreDeduction] = Field(description="Largest first; they add up to starts_at - unadjusted")
    band: tuple[int, int] = Field(description="The range the overall rating allows")
    unadjusted: int = Field(description="starts_at minus the deductions, before keeping it in the band")


def _site_score(rubric, scored: list, head: str) -> SiteScore | None:
    sc = scorer.score(rubric, scored, head)
    if sc is None:
        return None
    return SiteScore(
        value=sc.value, starts_at=scorer.START, band=sc.band, unadjusted=sc.unadjusted,
        deductions=[ScoreDeduction(check_id=d.check_id, category=rubric.check(d.check_id).category,
                                   status=d.status, points=d.points,
                                   meaning=rubric.check(d.check_id).statuses[d.status].meaning,
                                   plain=rubric.check(d.check_id).statuses[d.status].plain)
                    for d in sc.deductions])


# "In short" on the report: the protections worth saying first, in this order
# (the answers that count most for a reader who signs up).
SUMMARY_PROTECTIONS = ["sells_personal_data", "trains_ai_on_user_data", "deletion_on_request",
                       "access_and_export", "opt_out_of_tracking", "retention_period",
                       "breach_notification", "shares_for_advertising", "security_measures"]
SUMMARY_CONCERNS = 2
SUMMARY_LENGTH = 4


def _summary(rubric, scored: list, head: str, sc) -> list[str] | None:
    """A few sentences in the reader's words, from the rubric's plain lines
    (no model involved): what takes the most points off, then the most
    important protections. None for a rubric without plain lines."""
    if not any(st.plain for c in rubric.checks for st in c.statuses.values()):
        return None
    out: list[str] = []
    if head == "UNCLEAR":
        out.append("Their documents answer too few of the key questions to give a full rating.")
    for d in (sc.deductions if sc else [])[:SUMMARY_CONCERNS]:
        out.append(rubric.check(d.check_id).statuses[d.status].plain)
    answers = scorer.site_answers(rubric, scored)
    for check_id in SUMMARY_PROTECTIONS:
        if len(out) >= SUMMARY_LENGTH:
            break
        if check_id not in answers or check_id not in {c.id for c in rubric.checks}:
            continue
        status = rubric.check(check_id).statuses[answers[check_id]]
        if status.concern is None and status.plain not in out:
            out.append(status.plain)
    if not sc or not sc.deductions:
        out.insert(1 if head == "UNCLEAR" else 0, "Nothing in their documents took points off.")
    return out[:SUMMARY_LENGTH]


class Scorecard(BaseModel):
    rubric_version: str
    scorer_version: str
    headline: Literal["LIMITED", "MODERATE", "EXTENSIVE", "SEVERE", "NOT_DISCLOSED", "UNCLEAR"]
    score: SiteScore | None = Field(
        None, description="The overall rating out of 100; null when it is UNCLEAR or NOT_DISCLOSED")
    summary: list[str] | None = Field(
        None, description="\"In short\": a few sentences from the rubric's plain lines (no model), biggest "
                          "concerns first, then protections. Null when the rubric has no plain lines")
    headline_categories: list[str] = Field(description="Categories at the headline tier")
    categories: list[CategoryScore]
    analyzed_at: datetime
    documents: list[Literal["privacy", "terms"]]


class SiteLink(BaseModel):
    """The site's own page for a category's advice: its opt-out, settings or
    request page, found on its homepage or policy (links.py), or listed by
    hand for the sites whose settings pages nothing links to (source
    "known"). One per category, a known page first, then the most specific
    kind."""
    category: str
    kind: str
    url: str
    text: str = Field(description="The link's own words as found on the site, or our label for a known page")
    source: Literal["homepage", "privacy", "terms", "known"]


def _site_links(links: list) -> list[SiteLink]:
    return [SiteLink(category=l.category, kind=l.kind, url=l.url, text=l.text, source=l.source)
            for l in links]


FailureReason = Literal["unreachable", "blocked", "pdf_only", "timed_out", "no_policy", "error"]


class Failure(BaseModel):
    """Why we couldn't rate a site (failure.py), read from what the crawl recorded."""
    reason: FailureReason = Field(
        description="unreachable: the site didn't answer or doesn't exist; blocked: bot protection "
                    "turned us away; pdf_only: the policy is a PDF; timed_out: we ran out of time; "
                    "no_policy: nothing at the usual places; error: something broke on our side")
    message: str = Field(description="The reason in one plain sentence, for showing as is")
    tried: list[str] = Field(default_factory=list,
                             description="A few of the pages we tried and what happened, in plain words")


class Site(BaseModel):
    domain: str
    state: SiteState
    checked_at: datetime | None
    documents: list[Document]
    missing: list[Literal["privacy", "terms"]] = Field(description="Document types we have no copy of")
    not_rated: list[Literal["privacy", "terms"]] = Field(
        default_factory=list,
        description="Documents we have but the rating doesn't use (not analyzed, or the analysis failed). "
                    "With `missing`, says what the scorecard is not based on")
    failure: Failure | None = Field(None, description="For no_policy_found: why nothing was found")
    pending_request: PendingRequest | None
    recheck_after: datetime | None = Field(
        None, description="For no_policy_found: when a new request will crawl the site again; "
                          "null once that time has passed (a request now crawls again)")
    scorecard: Scorecard | None = Field(
        None, description="Ratings and evidence; null until the documents have been analyzed")
    links: list[SiteLink] = Field(
        default_factory=list, description="The site's own opt-out and settings pages, one per category")


class ApiError(BaseModel):
    error: str


def _documents(conn, domain: str) -> list[Document]:
    """Each of the site's documents at its rated version (db.RATED_FIRST):
    the newest one rated under the serving rubric, else the newest stored.
    A held document (the wrong page) is left out, so the report reads as if
    we never found it."""
    from .analysis import RUBRIC_VERSION

    rows = conn.execute(
        f"""SELECT d.doc_type, d.url, d.discovered_via, v.fetch_method, v.id, v.content_hash,
                  length(v.normalized_text), v.fetched_at,
                  (SELECT count(*) FROM document_versions v2 WHERE v2.document_id = d.id),
                  (SELECT count(*) FROM change_events c WHERE c.document_id = d.id AND c.kind = 'changed'),
                  greatest((SELECT max(v3.fetched_at) FROM document_versions v3
                            WHERE v3.document_id = d.id),
                           (SELECT max(k.checked_at) FROM document_checks k
                            WHERE k.document_id = d.id AND k.outcome <> 'failed')),
                  (SELECT count(DISTINCT d2.service_id) FROM document_versions v2
                   JOIN documents d2 ON d2.id = v2.document_id
                   WHERE v2.content_hash = v.content_hash AND d2.service_id <> s.id
                     AND d2.held_reason IS NULL)
           FROM services s
           JOIN documents d ON d.service_id = s.id AND d.held_reason IS NULL
           JOIN LATERAL (SELECT * FROM document_versions v
                         WHERE v.document_id = d.id
                         ORDER BY {db.RATED_FIRST}, v.fetched_at DESC LIMIT 1) v ON true
           WHERE s.domain = %(domain)s
           ORDER BY d.doc_type""",
        {"domain": domain, "rubric": RUBRIC_VERSION},
    ).fetchall()
    return [Document(type=r[0], url=r[1], discovered_via=r[2], fetch_method=r[3],
                     version_id=r[4], content_hash=r[5], chars=r[6], fetched_at=r[7],
                     versions_stored=r[8], changes_detected=r[9], checked_at=r[10],
                     shared_with=r[11])
            for r in rows]


def _pending(conn, domain: str) -> PendingRequest | None:
    row = conn.execute(
        """SELECT public_id, status, stage, requested_at,
                  (SELECT count(*) FROM analysis_requests q
                   WHERE q.status = 'queued' AND q.requested_at < r.requested_at)
           FROM analysis_requests r
           WHERE domain = %s AND status IN ('queued', 'running')""",
        (domain,),
    ).fetchone()
    if row is None:
        return None
    return PendingRequest(id=str(row[0]), status=row[1], stage=row[2], requested_at=row[3],
                          queue_ahead=row[4] if row[1] == "queued" else 0)


def _awaiting_analysis(conn, domain: str) -> bool:
    """A stored document of the site still has no rating and hasn't used up
    its tries (analysis.pending_versions). The web service has no API key, so
    only the on/off switch is checked here; the worker checks the rest."""
    from .analysis import pending_versions

    if os.environ.get("EXTRACTION_ENABLED", "1") != "1":
        return False
    return bool(pending_versions(conn, domain=domain, limit=1))


def _site_requests_today(conn, site: str) -> int:
    """New public requests in the last 24 hours for `site` or any of its subdomains."""
    return conn.execute(
        """SELECT count(*) FROM analysis_requests
           WHERE requested_at > now() - interval '24 hours' AND source = ANY(%s)
             AND (domain = %s OR right(domain, %s) = %s)""",
        (list(PUBLIC_SOURCES), site, len(site) + 1, "." + site)).fetchone()[0]


def _last_attempt(conn, domain: str) -> datetime | None:
    row = conn.execute(
        "SELECT max(attempted_at) FROM crawl_attempts WHERE domain = %s", (domain,)
    ).fetchone()
    return row[0] if row else None


def _what_you_can_do(a: Advice | None) -> WhatYouCanDo | None:
    if a is None:
        return None
    return WhatYouCanDo(title=a.title, why=a.why, learn_anchor=a.check_id,
                        steps=[AdviceStep(text=s.text, link=s.link) for s in a.steps])


def _scorecard(conn, docs: list[Document]) -> Scorecard | None:
    """Combine the latest analyzed version of each document into one card.
    Only verified findings appear, and only their verified quotes. A
    withdrawn finding (cli withdraw) is left out of the evidence and the
    rating alike, as if the model had never given it."""
    from .analysis import RUBRIC_VERSION

    rubric = load_rubric(RUBRIC_VERSION)
    book = load_advice(RUBRIC_VERSION)
    scored, evidence, analyzed, covered = [], {c: [] for c in rubric.categories}, [], []
    for d in docs:
        rows = conn.execute(
            """SELECT check_id, status, quotes, quotes_verified, verified, explanation, model,
                      provenance, reused_from_version_id IS NOT NULL, created_at
               FROM findings WHERE version_id = %s AND rubric_version = %s AND withdrawn_at IS NULL""",
            (d.version_id, rubric.version)).fetchall()
        if not rows:
            continue
        covered.append(d.type)
        scored += [scorer.ScoredFinding(r[0], r[1], r[4]) for r in rows]
        for (check_id, status, quotes, flags, verified, expl, model, prov, reused, created) in rows:
            analyzed.append(created)
            if not verified or status == NOT_DISCLOSED:
                continue
            check = rubric.check(check_id)
            if status not in check.statuses:
                continue
            evidence[check.category].append(Evidence(
                check_id=check_id, question=check.question, status=status,
                meaning=check.statuses[status].meaning, plain=check.statuses[status].plain,
                exposure=check.statuses[status].exposure,
                concern=check.statuses[status].concern,
                quotes=[q for q, ok in zip(quotes, flags) if ok], explanation=expl,
                document=d.type, provenance=prov, model=model, reused=reused,
                what_you_can_do=_what_you_can_do(book.for_finding(check_id, status))))
    if not covered:
        return None
    tiers, head = scorer.rate(rubric, scored)
    return Scorecard(
        rubric_version=rubric.version, scorer_version=scorer.version_for(rubric), headline=head,
        score=_site_score(rubric, scored, head),
        summary=_summary(rubric, scored, head, scorer.score(rubric, scored, head)),
        # s2 can rate a site above any one category (two high concerns make it
        # SEVERE); then the categories behind it are the EXTENSIVE/SEVERE ones
        headline_categories=[rubric.categories[c] for c, t in tiers.items() if t == head]
        or [rubric.categories[c] for c, t in tiers.items() if t in ("EXTENSIVE", "SEVERE")],
        categories=[CategoryScore(key=c, name=rubric.categories[c], tier=tiers[c],
                                  findings=evidence[c]) for c in rubric.categories],
        analyzed_at=max(analyzed), documents=covered)


def build_site(conn, domain: str) -> Site:
    docs = _documents(conn, domain)
    pending = _pending(conn, domain)
    if docs:
        state: SiteState = "ready"
        checked_at = max(d.fetched_at for d in docs)
    else:
        checked_at = _last_attempt(conn, domain)
        if pending is not None:
            state = "analyzing" if pending.status == "running" else "queued"
        elif checked_at is not None:
            state = "no_policy_found"
        else:
            state = "unknown"
    have = {d.type for d in docs}
    recheck = (checked_at + timedelta(days=NEGATIVE_TTL_DAYS)
               if state == "no_policy_found" and checked_at else None)
    if recheck and recheck <= datetime.now(timezone.utc):
        recheck = None  # past: a new request crawls again now
    card = _scorecard(conn, docs) if docs else None
    # What the rating actually rests on: a stored document the scorecard
    # doesn't cover is not part of it, even though we have it.
    rated = set(card.documents) if card else set()
    return Site(domain=domain, state=state, checked_at=checked_at, documents=docs,
                missing=[t for t in ("privacy", "terms") if t not in have],
                not_rated=[t for t in ("privacy", "terms") if t in have and t not in rated] if card else [],
                failure=failure.for_site(conn, domain) if state == "no_policy_found" else None,
                pending_request=pending, recheck_after=recheck, scorecard=card,
                links=_site_links(db.links_for_domain(conn, domain)))


@router.get("/sites/{domain}", response_model=Site,
            responses={400: {"model": ApiError}, 503: {"model": ApiError}},
            summary="Everything known about one site")
def get_site(domain: str, request: Request, response: Response):
    """Current documents, any analysis in progress, and (later) scores.

    `state` is `ready` once at least one document is stored. A site we have
    never seen is `unknown` (HTTP 200, not 404): an unknown site is a normal
    answer, and the client can offer to request an analysis.

    Supports `If-None-Match`: pollers get `304 Not Modified` until something
    changes."""
    clean = clean_domain(domain)
    if not clean:
        return JSONResponse({"error": "not a valid domain"}, status_code=400)
    try:
        conn = db.connect()
    except Exception:
        return JSONResponse({"error": "database unavailable"}, status_code=503)
    try:
        site = build_site(conn, clean)
    finally:
        conn.close()

    body = site.model_dump(mode="json")
    etag = '"' + hashlib.sha256(json.dumps(body, sort_keys=True).encode()).hexdigest()[:32] + '"'
    headers = {"ETag": etag, "Cache-Control": f"private, max-age={CACHE_SECONDS}"}
    if request.headers.get("if-none-match") == etag:
        return Response(status_code=304, headers=headers)
    return JSONResponse(body, headers=headers)


# --- analysis requests ----------------------------------------------------------

class _RateLimiter:
    """Sliding window per client (an hour unless told otherwise). In memory:
    fine for one web instance; move to the database if the web service is
    ever scaled out. Never written anywhere (the privacy page says so)."""

    MAX_CLIENTS = 50_000  # past this, clients with no hit in the window are dropped

    def __init__(self, per_hour: int, window: float = 3600) -> None:
        self.per_hour = per_hour  # hits allowed per window
        self.window = window
        self.hits: dict[str, deque] = defaultdict(deque)
        self.lock = threading.Lock()

    def allow(self, client: str) -> bool:
        now = time.monotonic()
        with self.lock:
            if len(self.hits) > self.MAX_CLIENTS:
                for key in [k for k, q in self.hits.items() if not q or now - q[-1] > self.window]:
                    del self.hits[key]
            q = self.hits[client]
            while q and now - q[0] > self.window:
                q.popleft()
            if len(q) >= self.per_hour:
                return False
            q.append(now)
            return True


_limiter = _RateLimiter(REQUESTS_PER_HOUR)
_daily_limiter = _RateLimiter(REQUESTS_PER_DAY, window=86400)
_lookup_limiter = _RateLimiter(LOOKUPS_PER_HOUR)
_report_limiter = _RateLimiter(REPORTS_PER_HOUR)

# Who is asking, for the per-client limit. Anyone can type an
# X-Forwarded-For header, so the API only believes two sources:
#   * CLIENT_IP_HEADER: a header the hosting platform sets itself, replacing
#     whatever the caller sent ("x-real-ip" on Railway). Empty means use the
#     address of the connection.
#   * our own website's server, which passes the visitor's address in
#     X-Imbroglio-Visitor-IP along with the shared WEB_CLIENT_KEY. Without
#     this every website visitor would share the website server's limit.
CLIENT_IP_HEADER = os.environ.get("CLIENT_IP_HEADER", "").strip().lower()
WEB_CLIENT_KEY = os.environ.get("WEB_CLIENT_KEY", "")


# The daily per-client limit counts an IPv6 client by this wider network.
# One customer is commonly handed a /48 (65,536 /64s), so per /64 a single
# person could rotate through enough networks to use up DAILY_REQUEST_CAP,
# and with it the day's analysis budget. The hourly limits stay per /64, so
# neighbours on one /48 only share the day's allowance.
DAILY_IPV6_PREFIX = 48


def _network(addr: str, v6_prefix: int = 64) -> str:
    """An IPv6 address counts as its /64 network (or `v6_prefix`): one home
    or phone is handed a whole /64, so counting single addresses would let
    anyone rotate past the limits. IPv4 addresses (and anything unparseable)
    count as given."""
    try:
        ip = ipaddress.ip_address(addr.strip().strip("[]").split("%")[0])
    except ValueError:
        return addr[:64]
    if ip.version == 6:
        if ip.ipv4_mapped is not None:
            return str(ip.ipv4_mapped)
        return str(ipaddress.ip_network(f"{ip}/{v6_prefix}", strict=False))
    return str(ip)


def client_address(request: Request, v6_prefix: int = 64) -> str:
    if WEB_CLIENT_KEY:
        key = request.headers.get("x-imbroglio-web-key", "")
        visitor = request.headers.get("x-imbroglio-visitor-ip", "").strip()
        if visitor and secrets.compare_digest(key.encode(), WEB_CLIENT_KEY.encode()):
            return "visitor " + _network(visitor[:64], v6_prefix)
    if CLIENT_IP_HEADER:
        # If the platform appends to a list, the last entry is the one it added.
        value = request.headers.get(CLIENT_IP_HEADER, "").split(",")[-1].strip()
        if value:
            return _network(value[:64], v6_prefix)
    return _network(request.client.host, v6_prefix) if request.client else "unknown"


class NewRequest(BaseModel):
    domain: str = Field(max_length=253, examples=["notion.so"])
    browser: bool = Field(True, description="Allow the headless-browser fallback for JavaScript-rendered pages")
    refresh: bool = Field(False, description="Re-analyze even if the site is already available")
    policy_url: str | None = Field(
        None, max_length=2000, examples=["https://notion.so/privacy"],
        description="A link to the site's privacy policy or terms, on the site itself (same registrable "
                    "domain). Tried first, and checked like any page we find. A new link gets one crawl "
                    "even if the site was recently checked and nothing was found")


class RequestAccepted(BaseModel):
    request_id: str | None = Field(
        description="A random id (UUID) for following the request; ids are never sequential")
    domain: str
    status: Literal["queued", "running", "already_available", "no_policy_found"]
    recheck_after: datetime | None = None
    failure: Failure | None = Field(None, description="For no_policy_found: why nothing was found")
    created: bool
    status_url: str | None


class AnalysisRequest(BaseModel):
    id: str
    domain: str
    status: Literal["queued", "running", "done", "failed"]
    stage: str | None
    progress: list[str]
    result: dict | None
    error: str | None
    request_count: int
    queue_ahead: int
    requested_at: datetime
    started_at: datetime | None
    finished_at: datetime | None
    failure: Failure | None = Field(
        None, description="When the request is done and found nothing, or failed: why, in plain words")


@router.post("/requests", status_code=202, response_model=RequestAccepted,
             responses={200: {"model": RequestAccepted}, 400: {"model": ApiError},
                        429: {"model": ApiError}, 503: {"model": ApiError}},
             summary="Ask for a site to be analyzed")
def create_request(body: NewRequest, request: Request):
    """Queues the site and returns immediately (202); follow it at
    `status_url`. Answered from the database instead (200, nothing queued)
    when the site already has documents (`already_available`) or was checked
    recently and had none (`no_policy_found`, with `recheck_after`), unless
    `refresh` is true.
    Duplicate requests for a site already in the queue join that job."""
    domain = clean_domain(body.domain)
    if not domain:
        return JSONResponse({"error": "not a valid domain"}, status_code=400)
    policy_url = None
    if body.policy_url and body.policy_url.strip():
        policy_url = same_site_link(body.policy_url, domain)
        if policy_url is None:
            return JSONResponse({"error": POLICY_LINK_ERROR}, status_code=400)
    client = client_address(request)
    try:
        conn = db.connect()
    except Exception:
        return JSONResponse({"error": "database unavailable"}, status_code=503)
    try:
        db.init_schema(conn)
        if not body.refresh:
            # A link nobody has given for this site lately gets one crawl
            # past both answers below (the per-client limits still apply).
            new_link = policy_url is not None and not jobs.link_used(conn, domain, policy_url,
                                                                       NEGATIVE_TTL_DAYS)
            docs = _documents(conn, domain)
            # A site stored but never rated (the day's analysis budget ran
            # out) is queued again rather than called available, and so is
            # one missing a document when a new policy link is given.
            if docs and not _awaiting_analysis(conn, domain) and \
                    not (new_link and len({d.type for d in docs}) < 2):
                return JSONResponse(RequestAccepted(request_id=None, domain=domain,
                                                    status="already_available", created=False,
                                                    status_url=None).model_dump(), status_code=200)
            last = _last_attempt(conn, domain)
            if not docs and not new_link and last and \
                    datetime.now(timezone.utc) - last < timedelta(days=NEGATIVE_TTL_DAYS):
                return JSONResponse(RequestAccepted(
                    request_id=None, domain=domain, status="no_policy_found", created=False,
                    status_url=None, recheck_after=last + timedelta(days=NEGATIVE_TTL_DAYS),
                    failure=failure.for_site(conn, domain),
                ).model_dump(mode="json"), status_code=200)
        if not _limiter.allow(client):
            return JSONResponse({"error": f"Rate limit: at most {REQUESTS_PER_HOUR} requests per hour."},
                                status_code=429, headers={"Retry-After": "600"})
        if not _daily_limiter.allow(client_address(request, DAILY_IPV6_PREFIX)):
            return JSONResponse({"error": f"Rate limit: at most {REQUESTS_PER_DAY} requests a day."},
                                status_code=429, headers={"Retry-After": "3600"})
        site = site_of(domain)
        if _pending(conn, domain) is None and _site_requests_today(conn, site) >= SITE_REQUESTS_PER_DAY:
            return JSONResponse({"error": f"Too many new requests for {site} and its subdomains "
                                          "today. Try again tomorrow."},
                                status_code=429, headers={"Retry-After": "3600"})
        today = conn.execute(
            """SELECT count(*) FROM analysis_requests
               WHERE requested_at > now() - interval '24 hours' AND source = ANY(%s)""",
            (list(PUBLIC_SOURCES),)).fetchone()[0]
        if today >= DAILY_REQUEST_CAP:
            return JSONResponse({"error": "Daily analysis limit reached. Try again tomorrow."},
                                status_code=429, headers={"Retry-After": "3600"})
        _, status, created, request_id = jobs.enqueue(conn, domain, source="api",
                                                      use_playwright=body.browser, policy_url=policy_url)
    finally:
        conn.close()
    return RequestAccepted(request_id=request_id, domain=domain, status=status, created=created,
                           status_url=f"/v1/requests/{request_id}")


@router.get("/requests/{request_id}", response_model=AnalysisRequest,
            responses={404: {"model": ApiError}}, summary="Follow an analysis")
def get_request(request_id: str):
    """Status, current step, and the live progress log. Poll every second or
    two while `status` is `queued` or `running`. `request_id` is the random id
    POST /v1/requests returned; anything else is not found."""
    conn = db.connect()
    try:
        job = jobs.find(conn, request_id)
    finally:
        conn.close()
    if job is None:
        return JSONResponse({"error": "request not found"}, status_code=404)
    return job


# --- problem reports -------------------------------------------------------------

ReportKind = Literal["rating", "quote", "wrong_document", "missing", "other"]
# Control characters other than newline and tab: they never belong in a
# message and can hide text or break the terminal the reports are read in.
_CONTROL_CHARS = re.compile(r"[\x00-\x08\x0b-\x1f\x7f]")


def _clean_text(value: str | None) -> str | None:
    if value is None:
        return None
    return _CONTROL_CHARS.sub("", value).strip() or None


def _site_page(value: str | None) -> str | None:
    """Only a path on our own site is worth keeping; anything else is noise
    or a link someone wants a reviewer to click."""
    if not value or "\\" in value or value.startswith("//"):
        return None  # "//evil.example/x" is another site, despite the leading slash
    if value.startswith("/") or value.startswith("https://imbroglio.io/"):
        return value
    return None


class NewReport(BaseModel):
    domain: str | None = Field(None, max_length=253, examples=["notion.so"])
    kind: ReportKind
    message: str = Field(min_length=10, max_length=4000)
    contact: str | None = Field(None, max_length=200, description="Email or handle, if a reply is wanted")
    page: str | None = Field(None, max_length=500, description="The page the report was sent from")
    website: str = Field("", description="Leave empty. Filled in by bots, not by people.")


class ReportReceived(BaseModel):
    id: int
    received_at: datetime


@router.post("/reports", status_code=201, response_model=ReportReceived,
             responses={400: {"model": ApiError}, 429: {"model": ApiError}, 503: {"model": ApiError}},
             summary="Report a wrong rating, quote, or document")
def create_report(body: NewReport, request: Request):
    """Tells the team that a finding looks wrong. A person rereads it against
    the stored document and withdraws it if the quote does not support it;
    nothing changes automatically. Reports are never shown publicly."""
    received = datetime.now(timezone.utc)
    if body.website:
        # A filled honeypot means a bot. Pretend it worked so it does not
        # learn to leave the field empty.
        return ReportReceived(id=0, received_at=received)
    domain = None
    if body.domain is not None and body.domain.strip():
        domain = clean_domain(body.domain)
        if not domain:
            return JSONResponse({"error": "not a valid domain"}, status_code=400)
    message = _clean_text(body.message) or ""
    if len(message) < 10:
        return JSONResponse({"error": "message is too short"}, status_code=400)
    client = client_address(request)
    if not _report_limiter.allow(client):
        return JSONResponse({"error": f"Rate limit: at most {REPORTS_PER_HOUR} reports per hour."},
                            status_code=429, headers={"Retry-After": "600"})
    try:
        conn = db.connect()
    except Exception:
        return JSONResponse({"error": "database unavailable"}, status_code=503)
    try:
        db.init_schema(conn)
        today = conn.execute(
            "SELECT count(*) FROM reports WHERE created_at > now() - interval '24 hours'"
        ).fetchone()[0]
        if today >= REPORTS_PER_DAY:
            return JSONResponse({"error": "Daily report limit reached. Try again tomorrow."},
                                status_code=429, headers={"Retry-After": "3600"})
        row = conn.execute(
            """INSERT INTO reports (domain, kind, message, contact, page, client)
               VALUES (%s, %s, %s, %s, %s, %s) RETURNING id, created_at""",
            (domain, body.kind, message, _clean_text(body.contact),
             _site_page(_clean_text(body.page)), client)).fetchone()
        conn.commit()
    finally:
        conn.close()
    return ReportReceived(id=row[0], received_at=row[1])


# --- privacy-preserving lookup ---------------------------------------------------

HASH_PREFIX = re.compile(r"^[0-9a-f]{3,8}$")


class LookupCategory(BaseModel):
    key: str
    name: str
    tier: Literal["LIMITED", "MODERATE", "EXTENSIVE", "SEVERE", "NOT_DISCLOSED", "INFO"]
    findings: int = Field(description="Verified findings behind this rating")


class LookupScores(BaseModel):
    rubric_version: str
    scorer_version: str
    headline: Literal["LIMITED", "MODERATE", "EXTENSIVE", "SEVERE", "NOT_DISCLOSED", "UNCLEAR"]
    score: int | None = Field(None, description="The overall rating out of 100, as on the scorecard; "
                                                "null when it is UNCLEAR or NOT_DISCLOSED")
    categories: list[LookupCategory]
    analyzed_at: datetime


class LookupEntry(BaseModel):
    hash: str
    documents: list[Literal["privacy", "terms"]]
    checked_at: datetime | None
    scores: LookupScores | None = Field(
        None, description="Ratings without the quotes, the same ones the site's scorecard shows. "
                          "Null until the site's documents have been analyzed")
    links: list[SiteLink] = Field(
        default_factory=list, description="The site's own opt-out and settings pages, one per category")
    changed_at: datetime | None = Field(
        None, description="When a change to one of the site's documents was last detected; null if never")


def _lookup_scores(conn, pattern: str) -> dict[str, LookupScores]:
    """domain_hash -> ratings for every analyzed site matching the prefix.
    Same rules as the scorecard (scorer.rate over the latest version of each
    document), plus how many findings back each category."""
    from .analysis import RUBRIC_VERSION

    rubric = load_rubric(RUBRIC_VERSION)
    out = {}
    for found in db.site_findings(conn, rubric.version, hash_like=pattern).values():
        scored = [scorer.ScoredFinding(c, s, v) for _, c, s, v, _ in found]
        tiers, head = scorer.rate(rubric, scored)
        site_score = scorer.score(rubric, scored, head)
        counts: dict[str, int] = {}
        for _, check_id, status, verified, _ in found:
            check = rubric.check(check_id)
            if verified and status != NOT_DISCLOSED and status in check.statuses:  # as the scorecard shows them
                counts[check.category] = counts.get(check.category, 0) + 1
        out[found[0][0]] = LookupScores(
            rubric_version=rubric.version, scorer_version=scorer.version_for(rubric),
            headline=head, analyzed_at=max(created for *_, created in found),
            score=site_score.value if site_score else None,
            categories=[LookupCategory(key=c, name=name, tier=tiers[c], findings=counts.get(c, 0))
                        for c, name in rubric.categories.items()])
    return out


class LookupResult(BaseModel):
    prefix: str
    sites: list[LookupEntry]


@router.get("/lookup/{prefix}", response_model=LookupResult,
            responses={400: {"model": ApiError}, 429: {"model": ApiError}},
            summary="Look up sites by hash prefix, without revealing the domain")
def lookup(prefix: str, request: Request, response: Response):
    """For clients that shouldn't reveal which site a user is on (the
    browser extension). Compute `sha256(domain)` locally (lowercase, no
    `www.`), send the first 4-8 hex characters, and find your site in the
    returned list by its full hash. The server only learns the prefix, which
    is shared by an enormous number of possible domains.

    Sites appear here once they have at least one stored document, and carry
    `scores` once those documents have been analyzed. The quotes behind each
    rating are on the site's scorecard (`/v1/sites/{domain}`); fetch that only
    when the user asks to see them, since it names the domain."""
    p = prefix.lower()
    if not HASH_PREFIX.match(p):
        return JSONResponse({"error": "prefix must be 3-8 lowercase hex characters"}, status_code=400)
    if not _lookup_limiter.allow(client_address(request)):
        return JSONResponse({"error": f"Rate limit: at most {LOOKUPS_PER_HOUR} lookups per hour."},
                            status_code=429, headers={"Retry-After": "600"})
    conn = db.connect()
    try:
        rows = conn.execute(
            """SELECT s.domain_hash, array_agg(DISTINCT d.doc_type ORDER BY d.doc_type),
                      max(v.fetched_at),
                      max((SELECT max(c.detected_at) FROM change_events c
                           WHERE c.document_id = d.id AND c.kind = 'changed'))
               FROM services s
               JOIN documents d ON d.service_id = s.id AND d.held_reason IS NULL
               JOIN document_versions v ON v.document_id = d.id
               WHERE s.domain_hash LIKE %s
               GROUP BY s.domain_hash
               LIMIT 500""",
            (p + "%",),
        ).fetchall()
        scores = _lookup_scores(conn, p + "%") if rows else {}
        links = db.links_by_hash(conn, p + "%") if rows else {}
    finally:
        conn.close()
    response.headers["Cache-Control"] = "private, max-age=300"
    return LookupResult(prefix=p, sites=[LookupEntry(hash=h, documents=docs, checked_at=t,
                                                     scores=scores.get(h),
                                                     links=_site_links(links.get(h, [])),
                                                     changed_at=changed)
                                         for h, docs, t, changed in rows])


# --- changes: what policies used to say ------------------------------------------

Topic = Literal["ai", "selling", "ads", "sensitive", "keeping", "court", "money"]


class ChangedSentence(BaseModel):
    old: str | None = Field(description="Null when the sentence is new")
    new: str | None = Field(description="Null when the sentence was taken out")
    topics: list[Topic]


class RatingAt(BaseModel):
    tier: Literal["LIMITED", "MODERATE", "EXTENSIVE", "SEVERE", "NOT_DISCLOSED", "UNCLEAR"]
    score: int


class RatingMove(BaseModel):
    was: RatingAt = Field(description="Today's reading with the answers this change moved put back")
    now: RatingAt


class ChangedAnswer(BaseModel):
    question: str
    was: str | None = Field(description="Null when the document didn't say")
    now: str | None


class PolicyChange(BaseModel):
    id: int
    domains: list[str] = Field(description="More than one when sites share the document")
    type: Literal["privacy", "terms"]
    url: str
    found_at: datetime = Field(description="When we found it; the site may have made the change earlier")
    topics: list[Topic] = Field(description="What the changed words are about, most common first")
    sentences: int = Field(description="How many sentences changed; `edits` holds the most telling ones")
    rating: RatingMove | None = Field(description="When the changed wording moved the site's rating")
    answers: list[ChangedAnswer] = Field(description="Answers whose quoted evidence is in a changed sentence")
    weight: float = Field(description="How telling the first sentence is, for ordering")
    edits: list[ChangedSentence]


class ChangesResponse(BaseModel):
    since: datetime | None = Field(description="When the first change was found")
    sites: int
    differed: int = Field(description="Times a stored document came back different at all. Those where no "
                                      "whole sentence was added, cut or reworded are not listed")
    changes: list[PolicyChange]


class SiteChanges(BaseModel):
    changes: list[PolicyChange]


SITE_EDITS = 12     # sentences per change on a site's own history


@router.get("/changes", response_model=ChangesResponse, responses={503: {"model": ApiError}},
            summary="Policy changes on every site, newest first")
def list_changes(response: Response):
    """The sentences sites added, took out or reworded, compared with the copy
    we kept. Everything quoted is the documents' own text; no model is
    involved. Rebuilt every half hour."""
    from . import changelog
    from .analysis import RUBRIC_VERSION

    try:
        conn = db.connect()
    except Exception:
        return JSONResponse({"error": "database unavailable"}, status_code=503)
    try:
        found = changelog.everything(conn, RUBRIC_VERSION)
    finally:
        conn.close()
    response.headers["Cache-Control"] = "private, max-age=300"
    return ChangesResponse(**found)


@router.get("/sites/{domain}/changes", response_model=SiteChanges,
            responses={400: {"model": ApiError}, 503: {"model": ApiError}},
            summary="How one site's documents changed, newest first")
def site_changes(domain: str, response: Response):
    """An empty list for a site that never changed, or that we don't know."""
    from . import changelog
    from .analysis import RUBRIC_VERSION

    clean = clean_domain(domain)
    if not clean:
        return JSONResponse({"error": "not a valid domain"}, status_code=400)
    try:
        conn = db.connect()
    except Exception:
        return JSONResponse({"error": "database unavailable"}, status_code=503)
    try:
        found = changelog.listing(conn, RUBRIC_VERSION, domain=clean, show=SITE_EDITS)
    finally:
        conn.close()
    response.headers["Cache-Control"] = "private, max-age=60"
    return SiteChanges(changes=found)


# --- learn: what users can do --------------------------------------------------

class LearnTopic(BaseModel):
    check_id: str
    category: str
    question: str
    title: str
    why: str
    applies_to: list[str] = Field(description="Finding statuses this advice is shown for")
    steps: list[AdviceStep]


class Guide(BaseModel):
    id: str
    title: str
    body: str


class Learn(BaseModel):
    topics: list[LearnTopic]
    guides: list[Guide]


@router.get("/learn", response_model=Learn, summary="What users can do about each kind of finding")
def learn(response: Response):
    """Everything behind the website's learn pages and the extension's "What
    can you do?" link: one topic per rubric check (anchor = `check_id`) plus
    general guides. Static content; never touches the database."""
    from .analysis import RUBRIC_VERSION

    rubric = load_rubric(RUBRIC_VERSION)
    book = load_advice(RUBRIC_VERSION)
    response.headers["Cache-Control"] = "public, max-age=3600"
    topics = [LearnTopic(check_id=a.check_id, category=rubric.categories[rubric.check(a.check_id).category],
                         question=rubric.check(a.check_id).question, title=a.title, why=a.why,
                         applies_to=list(a.applies_to),
                         steps=[AdviceStep(text=s.text, link=s.link) for s in a.steps])
              for a in book.checks.values()]
    return Learn(topics=topics, guides=[Guide(id=g.id, title=g.title, body=g.body) for g in book.general])


# --- rubric: how we score --------------------------------------------------------

class RubricStatus(BaseModel):
    status: str
    meaning: str
    plain: str | None = Field(None, description="The answer in plain words (rubric v1.0 on)")
    tier: Literal["LIMITED", "MODERATE", "EXTENSIVE", "SEVERE", "INFO"]
    concern: Literal["severe", "high", "medium", "info"] | None = Field(
        None, description="Scorer s2: how much this answer counts toward the overall rating; "
                          "info = reported but not rated, null = protective")
    points: int = Field(0, description="Points this answer takes off the score out of 100 when it counts "
                                       "(severe, high and medium concerns); 0 otherwise")
    same_concern_as: str | None = Field(
        None, description="Another check whose concern is about the same practice: when both answers "
                          "are concerns, only one counts")


class RubricCheck(BaseModel):
    check_id: str
    question: str
    statuses: list[RubricStatus] = Field(description="Every answer allowed, plus not_disclosed")


class RubricCategory(BaseModel):
    key: str
    name: str
    checks: list[RubricCheck]


class TierMeaning(BaseModel):
    tier: Literal["LIMITED", "MODERATE", "EXTENSIVE", "SEVERE", "NOT_DISCLOSED", "UNCLEAR", "INFO"]
    meaning: str


class RubricScoring(BaseModel):
    """The numbers behind the rules, so the website can run them on answers
    a reader picks ("Try the rules" on How we score) without restating them."""
    start: int = Field(description="Every rated site's score before deductions")
    bands: dict[str, tuple[int, int]] = Field(description="Score range for each overall rating, inclusive")
    moderate_needs: int = Field(description="Medium concerns that make a site MODERATE")
    min_high_answered: int = Field(description="Of the high-concern questions (those with a severe or high "
                                               "answer), how many must be answered for LIMITED; else UNCLEAR")
    limited_requires: list[str] = Field(description="Categories that need a counted answer for LIMITED")


class RubricInfo(BaseModel):
    rubric_version: str
    scorer_version: str
    rules: list[str] = Field(description="The scoring rules, in the order the scorer applies them")
    tiers: list[TierMeaning]
    categories: list[RubricCategory]
    scoring: RubricScoring | None = Field(None, description="Scorer s2 and later; null for s1")


@router.get("/rubric", response_model=RubricInfo, summary="The published rubric and scoring rules")
def rubric_info(response: Response):
    """Every question each document is checked against, every allowed answer
    with the rating it leads to, and the rules that turn answers into ratings
    (F5). Static content; never touches the database."""
    from .analysis import RUBRIC_VERSION

    rubric = load_rubric(RUBRIC_VERSION)
    response.headers["Cache-Control"] = "public, max-age=3600"
    return RubricInfo(
        rubric_version=rubric.version, scorer_version=scorer.version_for(rubric),
        rules=scorer.rules_for(rubric),
        tiers=[TierMeaning(tier=t, meaning=m) for t, m in scorer.tier_meanings(rubric).items()],
        categories=[RubricCategory(key=key, name=name, checks=[
            RubricCheck(check_id=c.id, question=c.question,
                        statuses=[RubricStatus(status=s.name, meaning=s.meaning, plain=s.plain,
                                               tier=scorer.answer_tier(s), concern=s.concern,
                                               points=scorer.answer_points(rubric, s),
                                               same_concern_as=s.same_concern_as)
                                  for s in c.statuses.values()])
            for c in rubric.checks if c.category == key])
            for key, name in rubric.categories.items()],
        scoring=RubricScoring(start=scorer.START, bands=scorer.bands_for(rubric),
                              moderate_needs=scorer.moderate_needs(rubric),
                              min_high_answered=scorer.MIN_HIGH_ANSWERED,
                              limited_requires=list(rubric.limited_requires))
        if rubric.uses_concerns else None)


# --- search ----------------------------------------------------------------------

class SearchResult(BaseModel):
    domain: str
    name: str | None
    documents: list[Literal["privacy", "terms"]]
    headline: Literal["LIMITED", "MODERATE", "EXTENSIVE", "SEVERE", "NOT_DISCLOSED", "UNCLEAR"] | None = Field(
        description="Null until the site has been analyzed")
    concerns: list[str] = Field(description="Categories rated EXTENSIVE or SEVERE")
    analyzed_at: datetime | None
    last_changed: datetime | None = Field(description="When a policy change was last detected")
    score: int | None = Field(None, description="Out of 100, as on the scorecard; null until analyzed, "
                                                "or when the rating is UNCLEAR or NOT_DISCLOSED")
    reason: str | None = Field(None, description="The answer that takes the most points off, in plain "
                                                 "words when the rubric has them; null when nothing does")


class SearchDeduction(BaseModel):
    check_id: str
    points: int = Field(description="Points this answer takes off the score")
    text: str = Field(description="The answer in plain words")


class SearchHit(SearchResult):
    deductions: list[SearchDeduction] = Field(
        description="Every answer that takes points off, biggest first; empty when nothing does "
                    "or the site has no score")
    band: tuple[int, int] | None = Field(
        description="The score range a site with this rating is kept in; null when there is no score")


class SearchResponse(BaseModel):
    query: str
    results: list[SearchHit]
    can_request: str | None = Field(
        description="When the query is a valid domain we have never seen: the domain to "
                    "offer for analysis (POST /v1/requests)")


@router.get("/search", response_model=SearchResponse,
            responses={503: {"model": ApiError}},
            summary="Find sites by name or domain")
def search_sites(q: str, response: Response, limit: int = 10):
    """Matches domains and names, best first: exact, prefix, substring, then
    close spellings (`facebok` finds facebook.com). Analyzed sites win ties.
    If the query is a domain we don't know, `can_request` offers it for
    analysis."""
    from . import search
    from .analysis import RUBRIC_VERSION

    try:
        conn = db.connect()
    except Exception:
        return JSONResponse({"error": "database unavailable"}, status_code=503)
    try:
        entries = search.catalogue(conn, RUBRIC_VERSION)
    finally:
        conn.close()
    hits = search.search(q, entries, limit=max(1, min(limit, 25)))
    as_domain = clean_domain(search.normalize(q)) if "." in q else None
    known = {e.domain for e in entries}
    response.headers["Cache-Control"] = "private, max-age=30"
    return SearchResponse(
        query=q,
        results=[SearchHit(**_search_result(e).model_dump(), band=e.band,
                           deductions=[SearchDeduction(check_id=c, points=p, text=s)
                                       for c, p, s in e.deductions])
                 for e in hits],
        can_request=as_domain if as_domain and as_domain not in known else None)


def _search_result(e) -> SearchResult:
    return SearchResult(domain=e.domain, name=e.name, documents=list(e.documents), headline=e.headline,
                        concerns=list(e.concerns), analyzed_at=e.analyzed_at, last_changed=e.last_changed,
                        score=e.score, reason=e.reason)


class RecentResponse(BaseModel):
    sites: list[SearchResult] = Field(description="Most recently analyzed first")


def _rated_sites() -> list | JSONResponse:
    """Every analyzed site, most recently analyzed first, or a 503 response."""
    from . import search
    from .analysis import RUBRIC_VERSION

    try:
        conn = db.connect()
    except Exception:
        return JSONResponse({"error": "database unavailable"}, status_code=503)
    try:
        entries = search.catalogue(conn, RUBRIC_VERSION)
    finally:
        conn.close()
    return sorted((e for e in entries if e.headline is not None and e.analyzed_at is not None),
                  key=lambda e: (e.analyzed_at, e.domain), reverse=True)


@router.get("/recent", response_model=RecentResponse,
            responses={503: {"model": ApiError}},
            summary="The sites analyzed most recently")
def recent_sites(response: Response, limit: int = 10):
    """The most recently analyzed sites with their ratings and scores, for
    the website's "Most recently rated" list. Same data as search."""
    rated = _rated_sites()
    if isinstance(rated, JSONResponse):
        return rated
    response.headers["Cache-Control"] = "private, max-age=60"
    return RecentResponse(sites=[_search_result(e) for e in rated[: max(1, min(limit, 25))]])


class SiteList(BaseModel):
    count: int = Field(description="How many sites are listed")
    sites: list[SearchResult] = Field(description="Every analyzed site, most recently analyzed first")


@router.get("/sites", response_model=SiteList,
            responses={503: {"model": ApiError}},
            summary="Every site we have rated")
def list_sites(response: Response):
    """Every analyzed site with its rating, score and biggest reason, for the
    website's index of rated sites. Same data as search and recent; sorting
    and filtering are left to the reader, since the whole list is small."""
    rated = _rated_sites()
    if isinstance(rated, JSONResponse):
        return rated
    response.headers["Cache-Control"] = "private, max-age=60"
    return SiteList(count=len(rated), sites=[_search_result(e) for e in rated])


@router.get("/health", include_in_schema=False)
def health_report():
    """Queue, worker and budget numbers for the health watch
    (.github/workflows/health.yml): counts and times only, never which sites
    were asked about. Behind the API password like every route but /healthz."""
    from . import health

    try:
        conn = db.connect()
    except Exception:
        return JSONResponse({"ok": False, "problems": ["The API can't reach the database."]},
                            status_code=503)
    try:
        return health.report(conn, PUBLIC_SOURCES)
    finally:
        conn.close()
