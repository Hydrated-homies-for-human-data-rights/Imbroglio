"""Discovery rules, with fake pages (no network).

Regressions from production data: 11 sites stored Cloudflare's privacy policy
(their homepage was a Cloudflare challenge page) and two stored Google's
(they followed a reCAPTCHA footer link)."""

import pytest

from imbroglio import locate

POLICY = ("Privacy Policy. We collect personal data such as your IP address. "
          "We share information with third parties and use cookies. ") * 30
CHALLENGE = ('<html><head><title>Just a moment...</title></head><body>'
             '<script src="/cdn-cgi/challenge-platform/h/b/orchestrate"></script>'
             '<a href="https://www.cloudflare.com/privacypolicy/">Privacy</a></body></html>')


def page(body: str) -> str:
    return f"<html><body><main>{body}</main></body></html>"


@pytest.fixture
def web(monkeypatch):
    """Map URL -> HTML; anything else 404s. Records every URL fetched."""
    pages: dict[str, str] = {}
    fetched: list[str] = []

    def fake_static(url, session=None):
        fetched.append(url)
        html = pages.get(url.rstrip("/"))
        return (html, "200") if html is not None else (None, "404")

    monkeypatch.setattr(locate, "fetch_static", fake_static)
    monkeypatch.setattr(locate, "fetch_rendered", lambda url: (None, "playwright:off"))
    return pages, fetched


def test_challenge_homepage_is_blocked_and_its_links_ignored(web):
    pages, fetched = web
    pages["https://kickstarter.com"] = CHALLENGE
    pages["https://www.cloudflare.com/privacypolicy"] = page(POLICY)  # must never be used
    result = locate.locate_all("kickstarter.com", use_playwright=False)
    assert not result["privacy"].ok
    assert "bot challenge" in " ".join(result["privacy"].notes)
    assert not any("cloudflare.com" in u for u in fetched)


def test_external_vendor_policy_rejected_and_own_page_used(web):
    pages, _ = web
    # reCAPTCHA footer link appears before the site's own link
    pages["https://sololearn.com"] = page(
        '<a href="https://policies.google.com/privacy">Privacy Policy</a>'
        '<a href="/legal/privacy">Privacy</a>')
    pages["https://policies.google.com/privacy"] = page("Google " + POLICY)
    pages["https://sololearn.com/legal/privacy"] = page("Sololearn " + POLICY)
    result = locate.locate_all("sololearn.com", use_playwright=False)
    assert result["privacy"].ok
    assert result["privacy"].url == "https://sololearn.com/legal/privacy"


def test_external_policy_without_site_name_is_not_accepted(web):
    pages, _ = web
    pages["https://wishlist.com"] = page('<a href="https://policies.google.com/privacy">Privacy Policy</a>')
    pages["https://policies.google.com/privacy"] = page("Google " + POLICY)
    result = locate.locate_all("wishlist.com", use_playwright=False)
    assert not result["privacy"].ok
    assert "another site's document" in " ".join(result["privacy"].notes)


def test_external_policy_that_names_the_site_is_accepted(web):
    pages, _ = web
    pages["https://youtube.com"] = page('<a href="https://policies.google.com/privacy">Privacy</a>')
    pages["https://policies.google.com/privacy"] = page("Google and YouTube " + POLICY)
    result = locate.locate_all("youtube.com", use_playwright=False)
    assert result["privacy"].ok
    assert result["privacy"].discovered_via == "link-text-external"


def test_links_on_another_sites_page_are_still_external(web):
    # keepassxc.org: "Privacy" -> GitHub's policy was rejected (it never names
    # KeePassXC), but GitHub's own links from that page were then taken as
    # same-site, and GitHub's privacy policy and terms were stored for it.
    pages, fetched = web
    pages["https://keepassxc.org"] = page(
        '<a href="https://docs.github.com/site-policy">Privacy</a>'
        '<a href="/about">About</a>')
    pages["https://docs.github.com/site-policy"] = page(
        "GitHub site policy. " + POLICY
        + '<a href="https://docs.github.com/privacy-statement">GitHub General Privacy Statement</a>'
        + '<a href="https://docs.github.com/terms">Terms of Service</a>')
    pages["https://docs.github.com/privacy-statement"] = page("GitHub " + LONG_POLICY)
    pages["https://docs.github.com/terms"] = page("GitHub " + TERMS)
    result = locate.locate_all("keepassxc.org", use_playwright=False)
    assert not result["privacy"].ok and not result["terms"].ok
    assert "another site's document" in " ".join(result["privacy"].notes)


def test_another_sites_document_reached_through_a_sibling_link_is_checked(web):
    # A parent company's privacy policy that names the site is fine, but its
    # link to the parent's own terms doesn't make those the site's terms.
    pages, _ = web
    pages["https://brand.test"] = page('<a href="https://parent.test/privacy">Privacy Policy</a>')
    pages["https://parent.test/privacy"] = page(
        "Parent Co. and Brand " + LONG_POLICY + '<a href="/terms">Terms of Service</a>')
    pages["https://parent.test/terms"] = page("Parent Co. website " + TERMS)
    result = locate.locate_all("brand.test", use_playwright=False)
    assert result["privacy"].ok and result["privacy"].discovered_via == "link-text-external"
    assert not result["terms"].ok


def test_a_spaced_out_name_still_names_the_site():
    assert locate.names_site("powerapps.com", "Microsoft Power Apps privacy statement")
    assert locate.names_site("leagueoflegends.com", "Riot Games runs League of Legends")
    assert not locate.names_site("keepassxc.org", "GitHub General Privacy Statement")


def test_a_name_has_to_be_whole_words():
    # usf.edu, Nov 17: Microsoft's privacy statement counted as naming USF
    # because "contact us. For" run together reads "contactusfor".
    assert not locate.names_site("usf.edu", "If you have questions, contact us. For more detail, see below.")
    assert not locate.names_site("drf.com", "We may transfer data under a DRFT agreement")
    assert not locate.names_site("rottentomatoes.com", "Rotten fruit and ripe tomatoes are not covered")
    assert locate.names_site("usf.edu", "The University of South Florida (USF) website")
    assert locate.names_site("usf.edu", "Questions? Write to privacy@usf.edu")
    assert locate.names_site("hackingwithswift.com", "Hacking with Swift is run by one person")
    assert locate.names_site("radio-canada.ca", "CBC/Radio-Canada terms of use")


# --- picking the right page (regressions: 11 of 44 rated sites, Oct 2026) ---

LONG_POLICY = POLICY * 3      # over SUBSTANTIAL_CHARS: a full document
TERMS = ("Terms of Service. By using the service you agree to these terms. Our liability is "
         "limited. We may terminate accounts. Governing law applies. ") * 60


def test_privacy_and_terms_link_to_terms_page_is_not_the_privacy_policy(web):
    # dropbox: footer "Privacy & terms" -> /terms was stored as the privacy policy
    pages, _ = web
    pages["https://dropbox.com"] = page('<a href="/terms">Privacy &amp; terms</a>')
    pages["https://dropbox.com/terms"] = page(TERMS + POLICY)
    pages["https://dropbox.com/privacy"] = page(LONG_POLICY)
    result = locate.locate_all("dropbox.com", use_playwright=False)
    assert result["privacy"].url == "https://dropbox.com/privacy"
    assert result["terms"].url == "https://dropbox.com/terms"


def test_one_combined_page_is_stored_once_not_as_both_documents(web):
    # 16 sites had one page stored as both their privacy policy and terms
    pages, _ = web
    pages["https://one.test"] = page('<a href="/legal">Privacy Policy</a> <a href="/legal">Terms of Service</a>')
    pages["https://one.test/legal"] = page(LONG_POLICY + TERMS)
    result = locate.locate_all("one.test", use_playwright=False)
    assert result["privacy"].ok and result["privacy"].url == "https://one.test/legal"
    assert not result["terms"].ok
    assert result["terms"].notes == ["same page as the privacy document"]


def test_two_addresses_with_the_same_text_are_one_page_kept_as_what_it_says(web):
    # /privacy and /terms both landing on the terms (a redirect, or one page
    # served at two paths): the page's own title decides, not the link
    pages, _ = web
    pages["https://two.test"] = page('<a href="/privacy">Privacy Policy</a> <a href="/terms">Terms of Service</a>')
    pages["https://two.test/privacy"] = page(TERMS + POLICY)
    pages["https://two.test/terms"] = page(TERMS + POLICY)
    result = locate.locate_all("two.test", use_playwright=False)
    assert result["terms"].ok and result["terms"].url == "https://two.test/terms"
    assert not result["privacy"].ok
    assert result["privacy"].notes[-1] == "same page as the terms document"


def test_short_privacy_hub_is_followed_to_the_full_policy(web):
    # reddit.com/privacy, apple.com/privacy: a short page that passes validation
    pages, _ = web
    pages["https://reddit.com"] = page('<a href="/privacy">Privacy</a>')
    pages["https://reddit.com/privacy"] = page(
        POLICY + '<a href="/policies/privacy-policy">Read our Privacy Policy</a>')
    pages["https://reddit.com/policies/privacy-policy"] = page(LONG_POLICY)
    result = locate.locate_all("reddit.com", use_playwright=False)
    assert result["privacy"].url == "https://reddit.com/policies/privacy-policy"
    assert result["privacy"].discovered_via == "hub-link"


def test_too_short_hub_is_followed_too(web):
    # airbnb, tumblr: the hub is a list of links, too short to validate at all
    pages, _ = web
    pages["https://tumblr.com"] = page('<a href="/policy/privacy">Privacy</a>')
    pages["https://tumblr.com/policy/privacy"] = page(
        'Choose your language: <a href="/privacy/en">Main Privacy Policy (English)</a> '
        '<a href="/privacy/de">Deutsch European Privacy Policy</a>')
    pages["https://tumblr.com/privacy/en"] = page(LONG_POLICY)
    pages["https://tumblr.com/privacy/de"] = page("Datenschutz " + LONG_POLICY)
    result = locate.locate_all("tumblr.com", use_playwright=False)
    assert result["privacy"].url == "https://tumblr.com/privacy/en"


def test_a_genuinely_short_policy_is_still_used(web):
    pages, _ = web
    pages["https://tiny.dev"] = page('<a href="/privacy">Privacy Policy</a>')
    pages["https://tiny.dev/privacy"] = page(POLICY)
    result = locate.locate_all("tiny.dev", use_playwright=False)
    assert result["privacy"].ok
    assert result["privacy"].url == "https://tiny.dev/privacy"


def test_a_small_sites_brief_policy_passes_the_floor_and_a_stub_does_not(web):
    # griggo.io (Nov 2026): a real policy of about 1,400 characters was
    # rejected as too short when the floor was 1,500.
    pages, _ = web
    sentence = POLICY[: len(POLICY) // 30]           # one sentence of the policy
    brief = sentence * 12                            # about 1,400 characters
    assert 1000 < len(brief) < 1500
    stub = sentence * 4                              # a fragment: under 1,000
    pages["https://griggo.test"] = page('<a href="/privacy">Privacy</a><a href="/terms">Terms</a>')
    pages["https://griggo.test/privacy"] = page(brief)
    pages["https://griggo.test/terms"] = page(stub)
    result = locate.locate_all("griggo.test", use_playwright=False)
    assert result["privacy"].ok and result["privacy"].url == "https://griggo.test/privacy"
    assert not result["terms"].ok
    assert "too short" in " ".join(result["terms"].notes)


def test_settings_pages_side_terms_and_articles_rank_below_the_real_document(web):
    pages, _ = web
    pages["https://snap.test"] = page(
        '<a href="/blog/why-privacy">Privacy matters</a>'
        '<a href="/choices">Your Privacy Choices</a>'
        '<a href="/geofilter-terms">Community Geofilter Terms</a>'
        '<a href="/legal/privacy-policy">Privacy Policy</a>'
        '<a href="/legal/terms">Terms of Service</a>')
    for path in ("/blog/why-privacy", "/choices"):
        pages[f"https://snap.test{path}"] = page(LONG_POLICY)
    pages["https://snap.test/geofilter-terms"] = page(TERMS)
    pages["https://snap.test/legal/privacy-policy"] = page(LONG_POLICY)
    pages["https://snap.test/legal/terms"] = page(TERMS)
    result = locate.locate_all("snap.test", use_playwright=False)
    assert result["privacy"].url == "https://snap.test/legal/privacy-policy"
    assert result["terms"].url == "https://snap.test/legal/terms"


def test_summary_page_is_not_stored_when_the_full_policy_is_unreachable(web):
    # reddit: the full policy URL is blocked; the marketing summary must not be rated
    pages, _ = web
    pages["https://reddit.com"] = page('<a href="/privacy">Privacy</a>')
    pages["https://reddit.com/privacy"] = page(
        POLICY + '<a href="https://www.reddit.com/policies/privacy-policy?__hstc=1&utm_source=x">'
        'Read the full Privacy Policy</a>'
        '<a href="https://www.reddit.com/policies/privacy-policy?__hstc=2">Privacy Policy</a>')
    result = locate.locate_all("reddit.com", use_playwright=False)
    assert not result["privacy"].ok
    notes = " ".join(result["privacy"].notes)
    assert "summary page" in notes
    assert notes.count("policies/privacy-policy ->") == 1    # tracking params stripped: one probe


def test_side_program_document_is_never_stored_but_its_links_are_followed(web):
    # snapchat's Geofilter terms, paypal's Balance terms: long, valid, wrong
    pages, _ = web
    pages["https://pay.test"] = page('<a href="/balance-terms">PayPal Balance Terms and Conditions</a>')
    pages["https://pay.test/balance-terms"] = page(
        "PayPal Balance Terms and Conditions. " + TERMS + '<a href="/user-agreement">User Agreement</a>')
    pages["https://pay.test/user-agreement"] = page("User Agreement. " + TERMS)
    result = locate.locate_all("pay.test", use_playwright=False)
    assert result["terms"].url == "https://pay.test/user-agreement"

    pages["https://geo.test"] = page('<a href="/geofilter">Terms</a>')
    pages["https://geo.test/geofilter"] = page("Community Geofilter Terms. " + TERMS)
    assert not locate.locate_all("geo.test", use_playwright=False)["terms"].ok


def test_missing_document_found_through_the_other_documents_links(web):
    # twitch: no footer links, terms not on any guessed path, but the privacy
    # policy links to it
    pages, _ = web
    pages["https://tw.test"] = page("welcome")
    pages["https://tw.test/privacy"] = page(LONG_POLICY + '<a href="/p/legal/tos">Terms of Service</a>')
    pages["https://tw.test/p/legal/tos"] = page(TERMS)
    result = locate.locate_all("tw.test", use_playwright=False)
    assert result["terms"].url == "https://tw.test/p/legal/tos"
    assert result["terms"].discovered_via == "sibling-link"


@pytest.mark.parametrize("path, text", [
    ("/subscriber_agreement/", "Steam Subscriber Agreement"),   # steam
    ("/legal/eula", "End User License Agreement"),
    ("/customer-agreement", "Customer Agreement"),
])
def test_terms_found_under_their_other_names(web, path, text):
    # Steam calls its terms a "Subscriber Agreement": none of the usual names
    # or guessed paths found it, so the site was rated on its privacy policy alone.
    pages, _ = web
    pages["https://st.test"] = page(f'<a href="/privacy">Privacy Policy</a> <a href="{path}">{text}</a>')
    pages["https://st.test/privacy"] = page(LONG_POLICY)
    pages["https://st.test" + path.rstrip("/")] = page(text + ". " + TERMS)
    result = locate.locate_all("st.test", use_playwright=False)
    assert result["terms"].ok and result["terms"].url.rstrip("/") == "https://st.test" + path.rstrip("/")


def test_legal_hub_survives_soft_404(web):
    # spotify: /terms and /terms-of-service serve the same stub; /legal is the real terms
    pages, _ = web
    pages["https://sp.test"] = page("welcome")
    stub = page("Spotify. Some stub page with an agreement mention. " * 40)
    pages["https://sp.test/terms"] = stub
    pages["https://sp.test/terms-of-service"] = stub
    pages["https://sp.test/legal"] = page(TERMS)
    assert locate.locate_all("sp.test", use_playwright=False)["terms"].url == "https://sp.test/legal"


def test_strip_tracking_keeps_real_parameters():
    assert (locate._strip_tracking("https://x.com/p?locale.x=en_US&utm_source=a&__hstc=1")
            == "https://x.com/p?locale.x=en_US")
    assert locate._strip_tracking("https://x.com/p") == "https://x.com/p"


@pytest.mark.parametrize("doc_type,url,via,text,expected", [
    ("privacy", "https://x.com/help/article/3175", "link-text", "Privacy Policy", 0),  # airbnb
    ("privacy", "https://x.com/privacy", "link-text", "Privacy Policy", 0),
    ("privacy", "https://x.com/privacy", "link-text", "Privacy", 2),
    ("privacy", "https://x.com/privacy", "common-path", "", 5),
    ("privacy", "https://x.com/terms", "link-text", "Privacy & terms", 7),
    ("privacy", "https://x.com/opt-out", "link-text", "Your Privacy Choices", 5),
    ("privacy", "https://x.com/blog/privacy", "link-text", "Privacy", 8),
    ("terms", "https://x.com/rewards-terms", "link-text", "Rewards Program Terms", 5),
    ("terms", "https://x.com/subscriber_agreement/", "link-text", "Subscriber Agreement", 0),
    ("privacy", "https://other.com/privacy", "link-text-external", "Privacy Policy", 10),
])
def test_rank(doc_type, url, via, text, expected):
    assert locate.rank(doc_type, url, via, text) == expected


@pytest.mark.parametrize("host,site", [
    ("policies.google.com", "google.com"),
    ("www.bbc.co.uk", "bbc.co.uk"),
    ("notion.so", "notion.so"),
])
def test_site_of(host, site):
    assert locate.site_of(host) == site


def test_a_page_too_long_to_be_one_policy_is_not_a_document():
    text = "This privacy policy explains the personal information we collect and share. " * 7000
    assert len(text) > locate.MAX_TEXT_CHARS
    ok, reason = locate._validate("privacy", text)
    assert not ok and reason.startswith("too long")
    assert locate._validate("privacy", text[:50_000])[0]


# Notices for one group of people or one kind of data (Dec 28, 2026: six live
# sites were rated from one instead of their main privacy policy).

@pytest.mark.parametrize("url, opening", [
    ("https://privacy.x.com/en/for-parents/childrens-online-privacy-policy/", "We offer apps directed to children."),
    ("https://x.co.uk/legal", "X Children\u2019s Privacy Policy for Under 13s"),
    ("https://x.com/consumer-health-data", "Consumer Health Data Privacy Policy"),
    ("https://x.com/legal", "November 18, 2026\nThis Consumer Health Data Privacy Notice supplements our policy"),
    ("https://x.com/recruiting-notice", "X Applicant Privacy Notice"),
    ("https://x.com/legal", "Privacy Notice for Job Applicants"),
])
def test_special_privacy_notices_are_not_the_main_policy(url, opening):
    assert locate._special_notice("privacy", url, opening)
    assert not locate._special_notice("terms", url, opening)


@pytest.mark.parametrize("url, opening", [
    ("https://pure.app/content/en/privacy", "PURE\u2019S PRIVACY POLICY\nIf you live in Washington, please see our\n"
                                            "Consumer Health Data Privacy Policy"),
    ("https://pbskids.org/privacy", "Privacy Policy\nFor Families Visiting PBS KIDS:"),
    ("https://careerscrossroad.com/pages/privacy.html", "This Privacy Policy governs the manner in which we collect"),
    ("https://x.com/privacy", "Privacy Policy. This policy covers how we handle children\u2019s privacy."),
])
def test_main_policies_that_mention_them_still_count(url, opening):
    assert not locate._special_notice("privacy", url, opening)


def test_special_notices_are_tried_after_the_main_policy():
    main = locate.rank("privacy", "https://x.com/privacy", "link-text", "Privacy")
    for url, text in (("https://x.com/consumer-health-data", "Consumer Health Data Privacy Policy"),
                      ("https://x.com/childrens-privacy", "Children\u2019s Privacy Policy"),
                      ("https://x.com/recruiting-notice", "Applicant Privacy Notice")):
        assert locate.rank("privacy", url, "link-text", text) > main


@pytest.mark.parametrize("url, opening, side", [
    ("https://x.com/legal/p", "X Privacy Policy\n| PRIVACY LINKS Cookie Policy |", False),
    ("https://x.com/legal/p", "X\u2019S U.S. PRIVACY POLICY, INCLUDING CALIFORNIA PRIVACY RIGHTS", False),
    ("https://x.com/pages/privacy-policy", "Page updated: August 2026\nSee: Privacy Settings and Opt-outs", False),
    ("https://x.com/legal/p", "California Privacy Notice\nThis adds to our Privacy Policy", True),
    ("https://x.com/legal/p", "Cookie Policy\nSee also our Privacy Policy", True),
    ("https://x.com/legal/p", "Privacy Policy Supplement", True),
    ("https://x.com/legal/p", "Privacy Notice for Creators", True),
    ("https://x.com/privacy", "Privacy Center\nLearn about our data practices", True),
])
def test_a_main_policy_that_mentions_side_documents_is_kept(url, opening, side):
    assert locate._side_title("privacy", url, opening) is side


def test_the_main_policy_wins_over_a_health_notice_linked_first(web):
    pages, _ = web
    pages["https://headspace.com"] = page('<a href="/consumer-health-data">Consumer Health Data Privacy Policy</a>'
                                          '<a href="/privacy-policy">Privacy Policy</a>')
    pages["https://headspace.com/consumer-health-data"] = page("Consumer Health Data " + POLICY)
    pages["https://headspace.com/privacy-policy"] = page("Headspace Privacy Policy. Cookie Policy. " + POLICY)
    assert locate.locate_all("headspace.com", use_playwright=False)["privacy"].url == \
        "https://headspace.com/privacy-policy"


def test_only_a_special_notice_means_no_policy_found(web):
    pages, _ = web
    pages["https://x.com"] = page('<a href="/recruiting-notice">Applicant Privacy Notice</a>')
    pages["https://x.com/recruiting-notice"] = page("Applicant " + POLICY)
    found = locate.locate_all("x.com", use_playwright=False)["privacy"]
    assert not found.ok and "job applicants" in " ".join(found.notes)
