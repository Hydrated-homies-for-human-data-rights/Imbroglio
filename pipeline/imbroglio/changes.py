"""What a policy change actually said, for the "What changed" page.

A change event only records that two fetches of a document hashed differently.
Plenty of those are not changes to the policy: a page that loaded half way, a
menu or cookie banner picked up once, a page served in another language, a
"last updated" date. This module compares the two texts sentence by sentence
and keeps an event only when whole sentences of the document were added,
removed or reworded. No model is involved: everything shown is the document's
own words, and the same two texts always give the same answer.

A sentence counts as added only if no earlier stored version had it, and as
removed only if no later one has it again, so a page that flips between two
copies never reads as news.
"""

from __future__ import annotations

import re
from dataclasses import dataclass, field
from difflib import SequenceMatcher

from .verify import canon

RULE = 1                   # raise when an answer here would differ, to redo every stored one
MIN_WORDS = 8              # shorter lines are headings, menu items, buttons
MAX_WORDS = 160            # longer "sentences" are lists run together
MAX_CHARS = 4000           # stop joining pieces of a "sentence" past this
MAX_PAIRS = 200_000        # a rewrite this big is listed, not matched up
SAME_SENTENCE = 0.55       # share of words two versions of one sentence keep
SAME_DOCUMENT = 0.35       # less in common than this: another page was served
HALF_LOADED = 0.6          # new text this much shorter, nothing added: a bad load

_MONTHS = ("january february march april may june july august september october "
           "november december jan feb mar apr jun jul aug sep sept oct nov dec").split()
_DATE = re.compile(
    r"\b(?:(?:%(m)s)\.? \d{1,2}(?:st|nd|rd|th)?,? \d{4}|\d{1,2}(?:st|nd|rd|th)? (?:%(m)s)\.?,? \d{4}"
    r"|(?:%(m)s)\.? \d{4}|\d{1,2}[/.-]\d{1,2}[/.-]\d{2,4}|\d{4}-\d{2}-\d{2})\b" % {"m": "|".join(_MONTHS)}, re.I)
_BREAK = re.compile(r"(?<=[.!?])[\"')\]]*\s+(?=[\"'(\[]*[A-Z0-9])")
_ABBREVIATION = re.compile(r"\b(?:e\.g|i\.e|etc|Inc|Ltd|Corp|Co|No|Art|Sec|U\.S|v|vs|Mr|Ms|St)\.$")
# Every repeat below is bounded. The text comes from other people's pages, and
# an open-ended one takes minutes on a long run of the wrong character.
_MARKUP = re.compile(r"!?\[([^\[\]]{0,500})\]\([^()]{0,1000}\)|[*_`#|]+")
_EMAIL = re.compile(r"\[email\s?protected\]|[^\s@]{1,64}@[^\s@]{1,190}\.\w{1,24}", re.I)   # hidden from some fetches
# UTF-8 bytes that were read as Latin-1 or Windows-1252, one character at a time
_CP1252 = "".join(c for b in range(0x80, 0xA0) if (c := bytes([b]).decode("cp1252", "ignore")))
_MISREAD = re.compile("[\u00c2-\u00f4][\u0080-\u00bf%s]{1,3}" % re.escape(_CP1252))


def _repair(m: re.Match) -> str:
    raw = b"".join(c.encode("latin-1") if ord(c) < 256 else c.encode("cp1252") for c in m.group())
    try:
        return raw.decode("utf-8")
    except UnicodeDecodeError:
        return m.group()


def _plain(text: str) -> str:
    text = _MISREAD.sub(_repair, text)
    return re.sub(r"\s+", " ", _MARKUP.sub(lambda m: m.group(1) or "", text)).strip(" -•·>")


def _key(sentence: str) -> str:
    """The sentence as bare words, dates dropped, so typography, markup and a
    new "effective" date never make two sentences different."""
    return " ".join(re.findall(r"\w+", canon(_DATE.sub(" ", _EMAIL.sub(" ", sentence)))))


def _mend(text: str, other: str) -> str:
    """A copy stored with its curly quotes broken ("Weâve") when the other
    copy has them right: put back what the damage stood for."""
    if text.count("â") + text.count("Â") < 4 or other.count("â") + other.count("Â") > 1:
        return text
    text = re.sub(r"Â\s?", " ", text)
    text = re.sub(r"(?<=\w)â(?=(?:s|t|re|ve|ll|d|m)\b)", "’", text)
    return re.sub(r"(?<!\w)â(?=\w)", "“", text).replace("â", "”")


def _letters(sentence: str) -> str:
    """Only the plain letters and digits: two copies of a sentence that agree
    here differ in spacing, punctuation or a character one of them lost."""
    return re.sub(r"[^a-z0-9]", "", _DATE.sub(" ", _EMAIL.sub(" ", sentence)).lower())


def sentences(text: str) -> list[tuple[str, str]]:
    """(sentence, key) for each full sentence of the document, in order."""
    out = []
    for line in text.split("\n"):
        held = ""
        for part in _BREAK.split(_plain(line)):
            held = f"{held} {part}".strip()
            if len(held) < MAX_CHARS and _ABBREVIATION.search(held[-8:]):
                continue
            key = _key(held)
            # a sentence ends like one; menus and link lists don't
            if MIN_WORDS <= len(key.split()) <= MAX_WORDS and re.search(r"[.!;:][\"')\]]*$", held):
                out.append((held, key))
            held = ""
    return out


@dataclass
class Edit:
    """One sentence that changed. `old` is None when it is new, `new` is None
    when it was taken out."""
    old: str | None
    new: str | None


# What a reader would want to find, by the words the change itself touches.
TOPICS: dict[str, re.Pattern] = {k: re.compile(v, re.I) for k, v in {
    "ai": r"\bAI\b|artificial intelligence|machine learning|language model|generative|chatbot"
          r"|\btrain(?:ing|s|ed)?\b[^.]{0,40}\bmodels?\b",
    "selling": r"\b(?:sell|sells|sold|selling|sale of|data brokers?|third[- ]part(?:y|ies)|affiliates|partners)\b",
    "ads": r"\badvertis\w+|\bads?\b|\bcookies?\b|\btrack(?:ing|ers?|ed)?\b|\bpixels?\b|\bprofiling\b",
    "sensitive": r"\bbiometric\w*|\bfac(?:e|ial) (?:scan|geometry|recognition|image)\w*|\bhealth\b|\bprecise location"
                 r"|\bgeolocation|\bchild(?:ren)?\b|\bminors?\b|\bvoiceprint|\bgenetic\b|\bsensitive\b",
    "keeping": r"\bretain\w*|\bretention\b|\bdelet\w+|\beras\w+|\bopt(?:ing)?[- ]?(?:out|in)\b|\bstore[sd]?\b[^.]{0,40}\b(?:days|months|years)\b",
    "court": r"\barbitrat\w+|\bclass[- ]action\w*|\bjury\b|\bgoverning law\b|\bliabilit\w+",
    "money": r"\bauto(?:matically)?[- ]renew\w*|\brenew(?:s|al)? automatically|\brefund\w*|\bcancel\w*|\bfees?\b|\bprices?\b",
}.items()}


def changed_words(old: str | None, new: str | None) -> str:
    """Only the words that differ, or the whole sentence when it's all new."""
    if old is None or new is None:
        return old or new or ""
    a, b = old.split(), new.split()
    out = []
    for op, i1, i2, j1, j2 in SequenceMatcher(None, a, b, autojunk=False).get_opcodes():
        if op != "equal":
            out += [" ".join(a[i1:i2]), " ".join(b[j1:j2])]
    return " / ".join(out)


def topics(edit: Edit) -> list[str]:
    said = changed_words(edit.old, edit.new)
    return [t for t, p in TOPICS.items() if p.search(said)]


@dataclass
class Difference:
    kind: str                       # "changed", or why it isn't one
    edits: list[Edit] = field(default_factory=list)
    kept: float = 1.0               # share of the old sentences still there


def _runs(texts: list[str]) -> str:
    return " \n ".join(f" {_key(_plain(t))} " for t in texts)


def compare(old: str, new: str, earlier: list[str] = (), later: list[str] = ()) -> Difference:
    """The sentences `new` added, took out or reworded. `earlier` and `later`
    are the document's other stored versions, before `old` and after `new`."""
    old, new = _mend(old, new), _mend(new, old)
    before, after = sentences(old), sentences(new)
    if not before or not after:
        return Difference("unreadable", kept=0.0)
    old_run, new_run = _runs([old]), _runs([new])
    past, future = _runs(list(earlier)), _runs(list(later))
    kept = sum(f" {k} " in new_run for _, k in before) / len(before)
    came_from = sum(f" {k} " in old_run for _, k in after) / len(after)
    if max(kept, came_from) < SAME_DOCUMENT:
        return Difference("another page", kept=kept)
    seen: set[str] = set()

    def fresh(pairs, *runs):
        out = []
        for s, k in pairs:
            if k in seen or "\ufffd" in s or any(f" {k} " in r for r in runs):
                continue
            seen.add(k)
            out.append((s, k))
        return out

    added = fresh(after, old_run, past)
    removed = fresh(before, new_run, future)
    if not added and len(new) < HALF_LOADED * len(old):
        return Difference("half loaded", kept=kept)
    if not removed and len(old) < HALF_LOADED * len(new) and kept > 0.9:
        # the old copy was the half-loaded one
        return Difference("half loaded", kept=kept)
    # the same sentence with a damaged apostrophe or a moved space isn't an edit
    twins = {_letters(s) for s, _ in added} & {_letters(s) for s, _ in removed} - {""}
    added = [(s, k) for s, k in added if _letters(s) not in twins]
    removed = [(s, k) for s, k in removed if _letters(s) not in twins]
    edits, used = [], set()
    match = len(added) * len(removed) <= MAX_PAIRS
    for s, k in added:
        words, best, at = k.split(), SAME_SENTENCE, None
        for i, (_, rk) in enumerate(removed if match else ()):
            if i in used:
                continue
            m = SequenceMatcher(None, words, rk.split(), autojunk=False)
            if m.real_quick_ratio() > best and m.quick_ratio() > best and (r := m.ratio()) > best:
                best, at = r, i
        if at is not None:
            used.add(at)
        edits.append(Edit(removed[at][0] if at is not None else None, s))
    edits += [Edit(s, None) for i, (s, _) in enumerate(removed) if i not in used]
    return Difference("changed" if edits else "nothing said", edits, kept)


# Which of a change's sentences to quote first. Rules, not a model: a sentence
# scores for what it is about and for the strong words the edit itself touches,
# and loses for reading badly on its own.
_TOPIC_WEIGHT = {"ai": 3, "selling": 2.5, "sensitive": 2.5, "ads": 1.5, "keeping": 2, "court": 2, "money": 1}
_STRONG = re.compile(
    r"\b(sells?|sold|train\w*|biometric\w*|face vectors?|voiceprints?|arbitrat\w+|class[- ]action\w*|retain\w*"
    r"|deleted?|precise|recordings?|do not|don.t|never|no longer|opt[- ]out|advertis\w+)\b", re.I)
# a rule for the reader, or an item from a list of what users may not do,
# says nothing about what the company does
_RULE = re.compile(r"\byou (?:may|must|shall|will|agree|represent|are (?:solely )?responsible)\b"
                   r"(?! (?:opt|be able|ask|request|choose))|^\W*to\b", re.I)
_USER_RULE = re.compile(r"\W*(?:\(?\w{1,3}[).]\s*)?(?:use|sell|copy|access|attempt|reproduce|engage|modify|reverse"
                        r"|scrape|upload|post|transmit|please)\b", re.I)


def weight(edit: Edit, proof: tuple[str, ...] = ()) -> float:
    """How much this sentence deserves to be the one quoted. `proof` holds
    the keys of quotes that moved the site's rating: those come first."""
    said, about = edit.new or edit.old or "", topics(edit)
    words = len(said.split())
    w = max((_TOPIC_WEIGHT[t] for t in about), default=0) + 0.4 * len(about)
    w += 0.8 * min(3, len({m.lower() for m in _STRONG.findall(changed_words(edit.old, edit.new))}))
    if proof and any(p in _key(edit.new or "") or p in _key(edit.old or "") for p in proof):
        w += 6
    if _RULE.search(said):
        w -= 2.5
    if _USER_RULE.match(said):
        w -= 9
    if said[:1].islower():     # starts mid-sentence
        w -= 6
    if words > 60:
        w -= (words - 60) / 15
    if words < 11:
        w -= 1
    return round(w, 1)
