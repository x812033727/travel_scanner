"""Step, pros-and-cons and video blocks: what the schema accepts and who reads their text."""

from __future__ import annotations

from typing import Any

import pytest
from pydantic import ValidationError

from app.guides import jev_review, pack_ingest, search
from app.guides.schemas import GuideDocument
from app.news_automation import policy, typography

BLOCKS: list[dict[str, Any]] = [
    {"type": "heading", "level": 2, "text": "安裝"},
    {"type": "step", "title": "下載安裝檔", "text": "到官方網站下載安裝檔。"},
    {"type": "step", "title": "執行安裝"},
    {"type": "pros_cons", "title": "免費版", "pros": ["不用信用卡"], "cons": ["每天有上限"]},
    {
        "type": "video",
        "video_id": "dQw4w9WgXcQ",
        "title": "三分鐘看懂",
        "caption": "實際操作畫面",
        "published": "2026-12-01",
    },
]


def document(blocks: list[dict[str, Any]] | None = None) -> GuideDocument:
    return GuideDocument.model_validate(
        {"title": "怎麼裝", "description": "三步裝好。", "blocks": blocks or BLOCKS, "sources": []}
    )


def test_the_blocks_round_trip_through_the_document() -> None:
    encoded = document().model_dump(mode="json")
    assert [block["type"] for block in encoded["blocks"]] == [
        "heading",
        "step",
        "step",
        "pros_cons",
        "video",
    ]
    assert encoded["blocks"][2] == {"type": "step", "title": "執行安裝", "text": ""}
    assert encoded["blocks"][4]["published"] == "2026-12-01"
    assert GuideDocument.model_validate(encoded) == document()


@pytest.mark.parametrize(
    "block",
    [
        {"type": "step", "title": " "},
        {"type": "step", "title": "有標題", "number": 3},
        {"type": "pros_cons", "pros": [], "cons": ["x"]},
        {"type": "pros_cons", "pros": ["x"]},
        {"type": "video", "video_id": "https://youtu.be/dQw4w9WgXcQ", "title": "t"},
        {"type": "video", "video_id": "dQw4w9WgXc", "title": "t"},
        {"type": "video", "video_id": "dQw4w9WgXcQ", "title": "t", "provider": "vimeo"},
    ],
    ids=["blank", "numbered", "no_pros", "no_cons", "url", "short_id", "extra"],
)
def test_malformed_blocks_are_refused(block: dict[str, Any]) -> None:
    with pytest.raises(ValidationError):
        document([block])


def test_every_reader_of_article_text_sees_the_new_blocks() -> None:
    doc = document()
    indexed = search.document_text(doc)
    whole = pack_ingest._document_text(doc)
    for words in ("下載安裝檔", "到官方網站下載安裝檔。", "不用信用卡", "每天有上限", "三分鐘看懂"):
        assert words in whole
    running = "".join(pack_ingest._body_parts(doc))
    assert "到官方網站下載安裝檔。" in running and "不用信用卡" in running
    assert "三分鐘看懂" not in running  # a video's title is a label, not running text
    units = [(unit.kind, unit.text) for unit in jev_review.extract_units(doc)]
    assert ("step", "下載安裝檔\n到官方網站下載安裝檔。") in units
    assert ("step", "執行安裝") in units
    assert ("pros_cons", "不用信用卡\n每天有上限") in units
    assert "下載安裝檔" in indexed.headings and "不用信用卡" in indexed.body
    assert "三分鐘看懂" in indexed.body
    for table in (policy._PROSE_FIELDS, typography._PROSE_FIELDS):
        assert table["step"] == ("title", "text")
        assert table["pros_cons"] == ("title", "pros", "cons")
        assert table["video"] == ("title", "caption")


def test_an_automated_story_cannot_embed_a_video() -> None:
    """The news writer's reply schema is the article's, so the model can write a video block
    with an id it made up. Steps and pros and cons are its own words; a video is not."""
    with_video = policy.hard_policy_problems(document(), "ai", "zh-TW", source_count=1)
    without = policy.hard_policy_problems(document(BLOCKS[:-1]), "ai", "zh-TW", source_count=1)
    assert [p for p in with_video if p not in without] == [
        "news_video: an automated story cannot embed a video"
    ]
