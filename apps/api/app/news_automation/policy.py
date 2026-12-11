from __future__ import annotations

import hashlib
import json
import re
import unicodedata
from collections.abc import Collection, Iterable, Mapping
from datetime import UTC, date, datetime
from typing import Any, Protocol
from urllib.parse import urlsplit

from app.guides.pack_ingest import lint_document
from app.guides.schemas import CalloutBlock, FaqBlock, GuideDocument, SummaryBlock, VideoBlock
from app.news_automation.schemas import GateView, Vertical
from app.site_pages.schemas import LinkBlock

CRYPTO_MARKERS: Mapping[str, str] = {
    "zh-TW": "不是投資建議",
    "zh-CN": "不是投资建议",
    "en": "not investment advice",
    "ja": "投資助言ではありません",
    "ko": "투자 조언이 아닙니다",
}
FORBIDDEN_CRYPTO = (
    "price target",
    "buy signal",
    "sell signal",
    "entry point",
    "exit point",
)
# A transaction verb alone describes what someone did (or was barred from doing).
# Only an instruction to the reader belongs in the hard recommendation gate. The
# editorial judge still reviews market-led reporting and claims about returns.
_CRYPTO_TRADE_VERB = r"(?:買進|買入|賣出|买进|买入|卖出)"
_CRYPTO_ZH_ADVICE = re.compile(
    rf"(?:建議|建议|推薦|推荐|應該|应该|最好|請|请|逢低|逢高)"
    rf"[^。！？.!?；;\n]{{0,12}}{_CRYPTO_TRADE_VERB}"
)
_CRYPTO_ZH_NEGATED_CUE = re.compile(
    r"(?:不屬於|不属于|不是|並非|并非|沒有|没有|不|未|非|無|无)\s*$"
)
_CRYPTO_ZH_READER_ADVICE = re.compile(
    rf"(?:你|您|讀者|读者|投資人|投资者)[^。！？.!?；;\n]{{0,12}}"
    rf"(?:要|應該|应该|最好|請|请|不要)[^。！？.!?；;\n]{{0,8}}{_CRYPTO_TRADE_VERB}"
)
_CRYPTO_ZH_IMPERATIVE = re.compile(
    rf"(?:^|[。！？；;]\s*)(?:(?:現在|现在)(?:\s*就)?|立即|馬上|马上|請|请)"
    rf"\s*{_CRYPTO_TRADE_VERB}"
)
_CRYPTO_ZH_BARE_IMPERATIVE = re.compile(
    rf"(?:^|[。！？；;]\s*){_CRYPTO_TRADE_VERB}"
    r"[^。！？.!?；;，,\n]{1,20}[，,]\s*"
    r"(?:等待|等候)[^。！？.!?；;\n]{0,12}(?:上漲|上涨|獲利|获利|反彈|反弹)"
)
_CRYPTO_ZH_STANDALONE_IMPERATIVE = re.compile(
    rf"(?:^|[。！？；;]\s*){_CRYPTO_TRADE_VERB}\s*"
    r"(?:[^的，,。！？.!?；;\n]{0,10}(?:幣|币)|股票|股份|持股|[a-z0-9]{2,12})"
    r"[。！？.!?]"
)
_CRYPTO_EN_ADVICE = re.compile(
    r"\b(?:you|readers?|investors?)\s+(?:should|must|need to|ought to)\s+"
    r"(?:not\s+)?(?:buy|sell)\b|^(?:buy|sell)(?:\s+\w+){0,4}\s+now\b|"
    r"^(?:buy|sell)\s+(?:this|these|your)\b|"
    r"^(?:buy|sell)(?:\s+\w+){1,4}\s+before\b|"
    r"\b(?:recommend|advise|suggest)\s+(?:buying|selling|to buy|to sell)\b"
)
_CRYPTO_EN_NEGATED_CUE = re.compile(r"\b(?:not|never|no|without|doesn't|don't)\s*$")
_CRYPTO_EN_NEGATED_SIGNAL = re.compile(r"\b(?:not|no|without)\s+(?:an?\s+)?$")
_CRYPTO_EN_STANDALONE_IMPERATIVE = re.compile(
    r"(?:^|[.!?]\s+)(?:buy|sell)\s+"
    r"(?!(?:orders?|signals?|sides?|walls?|pressure|volume|interest)\b)"
    r"(?:[a-z0-9-]+\s+){0,3}[a-z0-9-]+[.!?](?:\s|$)"
)
_CRYPTO_JA_ADVICE = re.compile(
    r"(?:今すぐ(?:買う|売る|購入|売却)|(?:買う|売る|購入|売却)す?べき|"
    r"(?:買う|売る|購入|売却)ことを(?:勧め|推奨))"
)
_CRYPTO_KO_ADVICE = re.compile(
    r"(?:지금\s*(?:매수|매도)하세요|(?:매수|매도)해야\s*합니다|"
    r"(?:매수|매도)를?\s*(?:권장|추천)합니다)"
)


def _crypto_recommendation(document: GuideDocument) -> bool:
    """Find direct trading advice in prose without treating reported trades as advice."""
    for _, original in _news_prose(document):
        prose = original.casefold()
        for term in FORBIDDEN_CRYPTO:
            for match in re.finditer(re.escape(term), prose):
                if not _CRYPTO_EN_NEGATED_SIGNAL.search(
                    prose[max(0, match.start() - 16):match.start()]
                ):
                    return True
        if any(pattern.search(prose) for pattern in (
            _CRYPTO_ZH_READER_ADVICE, _CRYPTO_ZH_IMPERATIVE, _CRYPTO_ZH_BARE_IMPERATIVE,
            _CRYPTO_ZH_STANDALONE_IMPERATIVE,
        )):
            return True
        if _CRYPTO_EN_STANDALONE_IMPERATIVE.search(prose):
            return True
        if any(pattern.search(prose) for pattern in (_CRYPTO_JA_ADVICE, _CRYPTO_KO_ADVICE)):
            return True
        for match in _CRYPTO_ZH_ADVICE.finditer(prose):
            if _CRYPTO_ZH_NEGATED_CUE.search(prose[max(0, match.start() - 8):match.start()]):
                continue
            return True
        for match in _CRYPTO_EN_ADVICE.finditer(prose):
            if not _CRYPTO_EN_NEGATED_CUE.search(prose[max(0, match.start() - 16):match.start()]):
                return True
    return False
FORBIDDEN_TECH = (
    "值得買",
    "該不該買",
    "buy now",
    "step-by-step exploit",
    "proof-of-concept exploit",
)
ALLOWED_TRANSITIONS: Mapping[str, frozenset[str]] = {
    "discovered": frozenset(
        {"drafting", "manual_review", "needs_evidence", "duplicate", "failed"}
    ),
    "drafting": frozenset({"verifying", "manual_review", "needs_redraft", "failed"}),
    "verifying": frozenset({"locale_review", "manual_review", "needs_redraft", "failed"}),
    "locale_review": frozenset({"jev_review", "manual_review", "needs_redraft", "failed"}),
    "jev_review": frozenset({"shadow_review", "manual_review", "published", "failed"}),
    "shadow_review": frozenset({"published", "rejected", "drafting"}),
    # "duplicate" is the judge's answer to an uncertain duplicate check.
    "manual_review": frozenset({"published", "rejected", "drafting", "duplicate"}),
    # A retry puts it back to discovered; nothing here can be published.
    "needs_evidence": frozenset({"discovered", "rejected"}),
    "needs_redraft": frozenset({"discovered", "rejected"}),
    "failed": frozenset({"drafting", "rejected"}),
    # The owner may take back a story the judge closed; it returns to the list it was in.
    "duplicate": frozenset({"rejected", "manual_review"}),
    "published": frozenset(),
    "rejected": frozenset({"manual_review", "needs_redraft"}),
}


# Manual-review holds that are steps of the workflow rather than problems: a verified
# Traditional Chinese draft waiting for the owner's decision, and a checked five-locale
# article (re-verified in the editor) waiting for the publish button.
ZH_DRAFT_READY = "news_zh_draft_ready"
READY_TO_PUBLISH = "news_ready_to_publish"
# The last two gates before publication (owner decision, 2026-09-25): the final editor found a
# problem it cannot fix without new evidence, or Jev's last call on the five locales was not
# "act" everywhere. The article is saved either way, so the owner can still publish it.
FINAL_EDIT_HOLD = "news_final_edit_hold"
JEV_FINAL_HOLD = "news_jev_final_hold"
# Set when an editor re-checks a candidate held for changed evidence against the current
# pages: the saved article is re-verified like an edited one, and then Jev makes the last
# call before anything is published.
EVIDENCE_REFRESH_MARKER = "news_evidence_refreshed"


class EvidenceLike(Protocol):
    role: str
    url: str
    is_first_party: bool


def evidence_site(url: str) -> str:
    """The website a page belongs to: its host, without a leading ``www.``."""
    host = (urlsplit(url).hostname or "").casefold().rstrip(".")
    return host.removeprefix("www.")


def evidence_site_count(rows: Iterable[EvidenceLike]) -> int:
    return len({evidence_site(row.url) for row in rows if row.role == "evidence"})


def evidence_present(rows: Iterable[EvidenceLike]) -> bool:
    """At least one evidence page, which is all a draft for the owner needs (owner
    decision, 2026-09-25): every enabled source is an official or trusted feed, and a
    person confirms each single-source article before it is translated and published."""
    return any(row.role == "evidence" for row in rows)


def evidence_sufficient(rows: Iterable[EvidenceLike]) -> bool:
    """Two evidence pages from two different websites, one of them first-party.

    Pages of one website are one source (owner decision, 2026-09-24): an announcement and
    its own related pages do not corroborate each other. Since 2026-09-25 this only
    guards automatic publication; a person may publish a single-source article.
    """
    usable = [row for row in rows if row.role == "evidence"]
    return evidence_site_count(usable) >= 2 and any(row.is_first_party for row in usable)


def auto_evidence_ok(
    rows: Iterable[EvidenceLike], trusted_sites: Collection[str] = frozenset()
) -> bool:
    """Enough evidence to publish without a person: two websites, one first-party page, or
    one page from a site trusted to stand alone.

    The owner decided on 2026-09-25 that an official announcement (the company's own site,
    blog or feed) may be published automatically on its own, reported as that company's
    statement. On 2026-09-28 the owner added the major newsrooms they named (TechCrunch, The
    Verge, CoinDesk): a source whose config has ``auto_publish_alone`` is one of
    ``trusted_sites``. Any other single website still waits for a person.
    """
    usable = [row for row in rows if row.role == "evidence"]
    return (
        evidence_sufficient(usable)
        or any(row.is_first_party for row in usable)
        or any(evidence_site(row.url) in trusted_sites for row in usable)
    )


def trusted_alone_sites(sources: Iterable[Any]) -> set[str]:
    """Websites of the enabled sources whose config says ``auto_publish_alone``."""
    sites: set[str] = set()
    for source in sources:
        if not (source.config_json or {}).get("auto_publish_alone"):
            continue
        sites.add(evidence_site(source.url))
        sites.update(
            host.casefold().rstrip(".").removeprefix("www.")
            for host in source.allowed_redirect_hosts_json or []
        )
    return sites


def transition_allowed(current: str, target: str) -> bool:
    return target in ALLOWED_TRANSITIONS.get(current, frozenset())


def normalized_title(value: str) -> str:
    normalized = unicodedata.normalize("NFKC", value).casefold()
    return " ".join(re.findall(r"[\w\u3400-\u9fff\u3040-\u30ff\uac00-\ud7af]+", normalized))


def content_fingerprint(*parts: str) -> str:
    encoded = "\n".join(part.strip() for part in parts).encode("utf-8")
    return hashlib.sha256(encoded).hexdigest()


# The story-only evidence hash (``NewsEvidence.body_hash``). The version prefix is stored
# with the value, so a later change to what it covers is read as "no body hash" and falls
# back to ``content_hash`` instead of holding every waiting candidate.
BODY_FINGERPRINT_VERSION = "body-v1"
# Below this much story text the hash would say too little: an empty or tiny body would
# match on every render and let a real edit elsewhere through. Such pages fall back to the
# full-region ``content_hash``.
MIN_BODY_CHARACTERS = 400
# The story elements must carry at least this share of the region's text. A page that keeps
# most of its story in loose <div> text would otherwise be judged on a few captions.
MIN_BODY_COVERAGE = 0.5


class StoryLike(Protocol):
    """``feeds.Article``: what a page's story is made of."""

    @property
    def headline(self) -> str: ...

    @property
    def paragraphs(self) -> tuple[str, ...]: ...

    @property
    def article_body(self) -> str: ...

    @property
    def region_characters(self) -> int: ...


def _story_text(value: str) -> str:
    return " ".join(unicodedata.normalize("NFKC", value).split())


def body_fingerprint(story: StoryLike) -> str | None:
    """Hash of the story alone, or None when there is too little story to trust it.

    It covers the page headline, the text of each story element (paragraphs, list items,
    headings, quotes, table cells) and the JSON-LD ``articleBody`` when present, each
    NFKC-normalised with whitespace collapsed. Rails, relative times, player scripts and
    bylines outside those elements do not change it; a changed number, sentence or added
    paragraph does. ``articleBody`` is never enough on its own, because publishers leave
    it stale after an edit: the visible paragraphs must meet the minimum by themselves.
    """

    paragraphs = [text for text in (_story_text(item) for item in story.paragraphs) if text]
    size = sum(len(text) for text in paragraphs)
    if size < MIN_BODY_CHARACTERS:
        return None
    if size < MIN_BODY_COVERAGE * story.region_characters:
        return None
    payload = "\n".join(
        [
            BODY_FINGERPRINT_VERSION,
            _story_text(story.headline),
            *paragraphs,
            "\x1e",
            _story_text(story.article_body),
        ]
    )
    digest = hashlib.sha256(payload.encode("utf-8")).hexdigest()
    return f"{BODY_FINGERPRINT_VERSION}:{digest}"


def current_body_hash(value: str | None) -> str | None:
    """A stored body hash, or None when it is missing or from another version."""

    if value and value.startswith(f"{BODY_FINGERPRINT_VERSION}:"):
        return value
    return None


def evidence_fingerprint(rows: list[dict[str, Any]]) -> str:
    normalized = [
        {"url": row["url"], "content_hash": row["content_hash"]}
        for row in sorted(rows, key=lambda item: str(item["url"]))
    ]
    return hashlib.sha256(
        json.dumps(normalized, ensure_ascii=False, separators=(",", ":")).encode("utf-8")
    ).hexdigest()


NEWS_ASSET_PREFIX = "/guides/news-assets/"
# The link to the vertical's topic hub the pipeline appends to each locale. Its URL names the
# locale, so it differs between locales on purpose.
TOPIC_LINK = re.compile(
    r"^https://mokaair\.com/(?:en|ja|ko|zh-TW|zh-CN)/life/topics/(?:ai-news|tech-news|crypto)$"
)


def is_topic_link(block: object) -> bool:
    return (
        isinstance(block, dict)
        and block.get("type") == "link"
        and TOPIC_LINK.match(str(block.get("url", ""))) is not None
    )


# The site's own non-investment-advice notice for crypto news, one per locale, each containing
# its CRYPTO_MARKERS phrase. The pipeline adds it where a model left none (on 2026-09-26 the
# writer and the translators omitted it in three locales), so no crypto story stops at the
# disclaimer check for something the site can write itself.
_LEGACY_CRYPTO_DISCLAIMERS: Mapping[str, tuple[str, str]] = {
    "zh-TW": (
        "這篇是新聞整理，不是投資建議",
        "本文整理公開報導與官方資訊，不推薦任何代幣、平台或操作，不是投資建議。"
        "加密資產風險高，做任何決定前請自行查證並評估風險。",
    ),
    "zh-CN": (
        "这篇是新闻整理，不是投资建议",
        "本文整理公开报道与官方信息，不推荐任何代币、平台或操作，不是投资建议。"
        "加密资产风险高，做任何决定前请自行核实并评估风险。",
    ),
    "en": (
        "A news summary, not investment advice",
        "This article summarises public reporting and official information. It recommends no "
        "token, platform or action, and it is not investment advice. Crypto assets carry high "
        "risk; check the facts and weigh the risks yourself before any decision.",
    ),
    "ja": (
        "ニュースのまとめであり、投資助言ではありません",
        "本記事は公開された報道と公式情報をまとめたもので、特定のトークン、プラットフォーム、"
        "行動を勧めるものではなく、投資助言ではありません。暗号資産はリスクが高いため、"
        "判断の前にご自身で事実を確認し、リスクを検討してください。",
    ),
    "ko": (
        "뉴스 정리이며 투자 조언이 아닙니다",
        "이 글은 공개 보도와 공식 정보를 정리한 것으로, 특정 토큰·플랫폼·행동을 권하지 않으며 "
        "투자 조언이 아닙니다. 암호화폐는 위험이 크니 결정하기 전에 직접 사실을 확인하고 "
        "위험을 판단하세요.",
    ),
}
# A site notice must not imply that an article used official sources. Keep the old texts
# recognizable as site additions: changing this wording must not invalidate saved reviews.
_SOURCE_NEUTRAL_DISCLAIMERS: Mapping[str, str] = {
    "zh-TW": (
        "本篇內容不是投資建議，不推薦任何代幣、平台或操作。"
        "加密資產風險高，做任何決定前請自行查證並評估風險。"
    ),
    "zh-CN": (
        "本篇内容不是投资建议，不推荐任何代币、平台或操作。"
        "加密资产风险高，做任何决定前请自行核实并评估风险。"
    ),
    "en": (
        "This article is not investment advice and recommends no token, platform or action. "
        "Crypto assets carry high risk; check the facts and weigh the risks yourself "
        "before any decision."
    ),
    "ja": (
        "本記事は投資助言ではありません。特定のトークン、プラットフォーム、行動を勧める"
        "ものではありません。暗号資産はリスクが高いため、判断の前にご自身で事実を確認し、"
        "リスクを検討してください。"
    ),
    "ko": (
        "이 글은 투자 조언이 아닙니다. 특정 토큰·플랫폼·행동을 권하지 않습니다. "
        "암호화폐는 위험이 크니 결정하기 전에 직접 사실을 확인하고 위험을 판단하세요."
    ),
}
CRYPTO_DISCLAIMERS: Mapping[str, tuple[str, str]] = {
    locale: (_LEGACY_CRYPTO_DISCLAIMERS[locale][0], text)
    for locale, text in _SOURCE_NEUTRAL_DISCLAIMERS.items()
}
_DISCLAIMER_TEXTS = frozenset(
    text
    for _title, text in (*_LEGACY_CRYPTO_DISCLAIMERS.values(), *CRYPTO_DISCLAIMERS.values())
)
# Only explicit negative phrases seen in held Japanese/Korean translations. Do not infer
# a disclaimer from a general risk warning or an arbitrary paraphrase.
_TRANSLATED_CRYPTO_MARKERS: Mapping[str, tuple[str, ...]] = {
    "ja": ("投資助言でもありません", "投資助言ではない"),
    "ko": ("투자 조언이 아니다", "투자 조언이 아님", "투자 조언 아님"),
}


def _is_crypto_disclaimer(block: object, locale: str) -> bool:
    if not isinstance(block, CalloutBlock):
        return False
    markers = (CRYPTO_MARKERS[locale], *_TRANSLATED_CRYPTO_MARKERS.get(locale, ()))
    return any(
        marker.casefold() in field.casefold()
        for marker in markers
        for field in (block.title, block.text)
    )


def is_site_disclaimer(block: object) -> bool:
    return (
        isinstance(block, dict)
        and block.get("type") == "callout"
        and block.get("text") in _DISCLAIMER_TEXTS
    )


def with_crypto_disclaimer(document: GuideDocument, vertical: str, locale: str) -> GuideDocument:
    """A crypto story with a disclaimer callout the hard checks accept, added if it has none."""
    if vertical != "crypto":
        return document
    if any(_is_crypto_disclaimer(block, locale) for block in document.blocks):
        # Keep an explicit title/body warning as authored. Appending the marker to its body
        # undoes a reviewer's removal of a redundant tail and makes round two fail again.
        return document
    title, text = CRYPTO_DISCLAIMERS[locale]
    encoded = document.model_dump(mode="json")
    notice = {"type": "callout", "tone": "info", "title": title, "text": text}
    # Before the topic link, which stays last.
    position = next(
        (index for index, block in enumerate(encoded["blocks"]) if is_topic_link(block)),
        len(encoded["blocks"]),
    )
    encoded["blocks"].insert(position, notice)
    return GuideDocument.model_validate(encoded)


def is_site_asset(block: object) -> bool:
    """An image the pipeline drew for the story (``ensure_assets``), not one a model wrote."""
    return (
        isinstance(block, dict)
        and block.get("type") == "image"
        and str(block.get("src", "")).startswith(NEWS_ASSET_PREFIX)
    )


def _without_site_additions(document: GuideDocument) -> dict[str, Any]:
    encoded = document.model_dump(mode="json")
    hero = encoded.get("hero")
    if isinstance(hero, dict) and str(hero.get("src", "")).startswith(NEWS_ASSET_PREFIX):
        encoded["hero"] = None
    encoded["blocks"] = [
        block
        for block in encoded["blocks"]
        if not (is_topic_link(block) or is_site_asset(block))
    ]
    return encoded


def site_additions_removed(document: GuideDocument) -> GuideDocument:
    """The article as the models wrote it: no topic link, and no artwork the pipeline drew.

    Stage two adds both after every model step. A rerun starts from a zh-TW text that already
    carries them, and a reviewer comparing it with a fresh translation (told to add no image)
    held the translation for a "missing" hero and diagram on 2026-09-26.
    """
    return GuideDocument.model_validate(_without_site_additions(document))


def for_review(document: GuideDocument) -> dict[str, Any]:
    """The document as a reviewing model sees it, without anything the pipeline adds.

    The topic link names the locale in its URL, so a reviewer comparing a translation with
    the zh-TW source reported it as a mismatch and held the article (2026-09-26).
    """
    return _without_site_additions(document)


def document_fingerprint(document: GuideDocument) -> str:
    encoded = _without_site_additions(document)
    # The site's own notice, so adding it where a model left none keeps a verification of the
    # text valid.
    encoded["blocks"] = [block for block in encoded["blocks"] if not is_site_disclaimer(block)]
    return hashlib.sha256(
        json.dumps(
            encoded,
            ensure_ascii=False,
            sort_keys=True,
            separators=(",", ":"),
        ).encode("utf-8")
    ).hexdigest()


def event_date_problems(
    event_date: date,
    slug: str,
    evidence_dates: list[date],
    *,
    today: date | None = None,
) -> list[str]:
    problems: list[str] = []
    current = today or datetime.now(UTC).date()
    if event_date > current:
        problems.append("event_date_future")
    if evidence_dates and event_date > max(evidence_dates):
        problems.append("event_date_after_evidence")
    if not slug.endswith(event_date.strftime("%Y%m%d")):
        problems.append("event_date_slug_mismatch")
    return problems


def _visible_text(document: GuideDocument) -> str:
    return json.dumps(document.model_dump(mode="json"), ensure_ascii=False).casefold()


_CJK = r"[\u3005\u3007\u3040-\u30ff\u3400-\u9fff\uf900-\ufaff\U00020000-\U0002fa1f]"
_CJK_PUNCTUATION = {
    locale: re.compile(rf"(?<={_CJK})[{marks}]|[{marks}](?={_CJK})")
    for locale, marks in (("zh-TW", r",:;?!()"), ("zh-CN", r",:;?!()"), ("ja", r":;?!()"))
}
# A bare URL ends at whitespace or a quote delimiter. Full-width punctuation can
# be part of a Unicode path/query, so an undelimited token stays a URL.
_PROSE_URL = re.compile(r'''(?:https?://|mailto:|www\.)[^\s<>"']+''', re.I)
_PROSE_FIELDS = {
    "heading": ("text",),
    "paragraph": ("text",),
    "list": ("items",),
    "summary": ("items",),
    "table": ("header", "rows", "caption"),
    "callout": ("title", "text"),
    "faq": ("items",),
    "image": ("alt", "caption", "description"),
    "link": ("text",),
    "partner_link": ("label", "note"),
    "offer": ("heading",),
    "code": ("label",),
    "step": ("title", "text"),
    "pros_cons": ("title", "pros", "cons"),
    "video": ("title", "caption"),
}


def _prose_strings(value: Any, path: str) -> Iterable[tuple[str, str]]:
    if isinstance(value, str):
        yield path, _mask_prose_urls(value)
    elif isinstance(value, list):
        for index, item in enumerate(value):
            yield from _prose_strings(item, f"{path}[{index}]")
    elif isinstance(value, dict):
        for key, item in value.items():
            yield from _prose_strings(item, f"{path}.{key}")


def _mask_prose_urls(text: str) -> str:
    # Detection only: retain character offsets and never change the document/hash.
    return _PROSE_URL.sub(lambda match: " " * len(match.group()), text)


def _news_prose(document: GuideDocument) -> Iterable[tuple[str, str]]:
    """Localized prose with code/URLs masked and original source/credit metadata omitted."""
    yield "title", _mask_prose_urls(document.title)
    yield "description", _mask_prose_urls(document.description)
    if document.hero is not None:
        yield "hero.alt", _mask_prose_urls(document.hero.alt)
    for index, block in enumerate(document.blocks):
        path = f"blocks[{index}]"
        encoded = block.model_dump(mode="json")
        if block.type == "rich_paragraph":
            # Adjacency also crosses inline links/text. Code is an opaque span, not
            # prose; keep its width so the diagnostic still names the rendered offset.
            parts: list[str] = []
            text_run: list[str] = []
            for node in encoded["inlines"]:
                text = node["text"]
                if node["type"] == "text":
                    text_run.append(text)
                    continue
                # Links and code have known boundaries. Mask each text run and
                # link label separately so a URL cannot swallow the next label.
                parts.append(_mask_prose_urls("".join(text_run)))
                text_run = []
                if node["type"] == "code":
                    parts.append(" " * len(text))
                else:
                    parts.append(_mask_prose_urls(text))
            parts.append(_mask_prose_urls("".join(text_run)))
            yield f"{path}.inlines", "".join(parts)
        else:
            for field in _PROSE_FIELDS.get(block.type, ()):
                yield from _prose_strings(encoded[field], f"{path}.{field}")


def _punctuation_problems(document: GuideDocument, locale: str) -> list[str]:
    pattern = _CJK_PUNCTUATION.get(locale)
    if pattern is None:
        return []
    problems: list[str] = []
    for path, prose in _news_prose(document):
        positions = [str(match.start() + 1) for match in pattern.finditer(prose)]
        if positions:
            problems.append(
                f"news_punctuation: {path}: use full-width punctuation next to CJK text "
                f"at character(s) {', '.join(positions)}"
            )
    return problems


def hard_policy_problems(
    document: GuideDocument, vertical: Vertical, locale: str, *, source_count: int
) -> list[str]:
    topics: list[str] = {
        "ai": ["ai", "ai-news"],
        "tech": ["tech", "tech-news"],
        "crypto": ["finance", "crypto"],
    }[vertical]
    has_crypto_disclaimer = vertical == "crypto" and any(
        _is_crypto_disclaimer(block, locale) for block in document.blocks
    )
    # News recognizes an explicit warning in either callout field. Keep the generic finance
    # rule unchanged for other articles, and retain every other error on the original text.
    problems = [
        f"{problem.code}: {problem.message}"
        for problem in lint_document(document, "life", topics=topics)
        if problem.level == "error"
        and not (problem.code == "finance_no_disclaimer" and has_crypto_disclaimer)
    ]
    problems.extend(_punctuation_problems(document, locale))
    if not any(isinstance(block, SummaryBlock) for block in document.blocks):
        problems.append("news_summary: a summary block is required")
    if not any(isinstance(block, FaqBlock) for block in document.blocks):
        problems.append("news_faq: an FAQ block is required")
    # The writer's reply schema is the article's, so it can name a video; it cannot know one.
    # A video reaches a story only from an editor, after the story exists.
    if any(isinstance(block, VideoBlock) for block in document.blocks):
        problems.append("news_video: an automated story cannot embed a video")
    # The owner retired the fixed editorial-process figure. ensure_assets now supplies
    # hero/social artwork only; requiring that removed figure blocks every publication.
    topic = {"ai": "ai-news", "tech": "tech-news", "crypto": "crypto"}[vertical]
    topic_url = f"https://mokaair.com/{locale}/life/topics/{topic}"
    if not any(
        isinstance(block, LinkBlock) and block.url == topic_url for block in document.blocks
    ):
        problems.append("news_topic_link: the localized dynamic topic link is required")
    if source_count < 1:
        problems.append("news_sources: evidence from at least one website is required")
    text = _visible_text(document)
    if vertical == "crypto":
        marker = CRYPTO_MARKERS[locale].casefold()
        if marker not in text and not has_crypto_disclaimer:
            problems.append(f"crypto_disclaimer: missing {CRYPTO_MARKERS[locale]}")
        if _crypto_recommendation(document):
            problems.append("crypto_recommendation: price or trading language is not allowed")
        if not has_crypto_disclaimer:
            problems.append("crypto_disclaimer_block: disclaimer must be a callout")
    if vertical == "tech" and any(term.casefold() in text for term in FORBIDDEN_TECH):
        problems.append("tech_recommendation: buying or actionable exploit advice is not allowed")
    return problems


def gate_result(
    vertical: Vertical,
    *,
    started_at: datetime,
    labelled: int,
    agreements: int,
    serious_false_positives: int,
    min_days: int,
    min_candidates: int,
    min_agreement: float,
    now: datetime | None = None,
) -> GateView:
    current = now or datetime.now(UTC)
    if started_at.tzinfo is None:
        started_at = started_at.replace(tzinfo=UTC)
    days = max(0, int((current - started_at).total_seconds() // 86_400))
    rate = agreements / labelled if labelled else 0.0
    reasons: list[str] = []
    if days < min_days:
        reasons.append(f"shadow_days:{days}/{min_days}")
    if labelled < min_candidates:
        reasons.append(f"labelled_candidates:{labelled}/{min_candidates}")
    if rate < min_agreement:
        reasons.append(f"agreement_rate:{rate:.3f}/{min_agreement:.3f}")
    if serious_false_positives:
        reasons.append(f"serious_false_positives:{serious_false_positives}")
    return GateView(
        vertical=vertical,
        days=days,
        labelled_candidates=labelled,
        agreements=agreements,
        agreement_rate=rate,
        serious_false_positives=serious_false_positives,
        eligible=not reasons,
        reasons=reasons,
    )
