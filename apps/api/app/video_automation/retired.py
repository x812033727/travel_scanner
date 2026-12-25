"""The host lines the owner stopped (2026-12-25: 漫劇 and Shorts are made in conversations now).

The worker still knocks for work and the database may still hold switches turned on, so what
stops a line is here and not in the settings: the site hands out nothing for it, starts nothing
for it and publishes nothing by itself. The settings forms went with the lines, which leaves no
other way to turn them off, and none to turn one back on by accident.

Not retired: brand stories (``kind: "story"``), which use the same series tables; the paid media
switch, models and caps kept in the drama settings, which videos made in conversations are drawn
with; and everything that reads what was already made, the numbers of a published Short included.

The code behind a retired line stays until its own ticket removes it
(``tasks/open/2026-12-25-remove-the-drama-and-shorts-host.md``); its tests run it with these
switches off.
"""

from __future__ import annotations

from app.problems import AppError

DRAMA_LINE_RETIRED = True
SHORTS_LINE_RETIRED = True

# The series kind of the one line that is still made by the worker from the series tables.
RUNNING_SERIES_KIND = "story"

DRAMA_CODE = "video_drama_line_retired"
DRAMA_DETAIL = "漫劇的主機產線已停用：影片改在對話裡製作，做好再匯入影片審核"
SHORTS_CODE = "video_shorts_line_retired"
SHORTS_DETAIL = "Shorts 的主機產線已停用：影片改在對話裡製作，做好再推到影片審核"


def drama_line_stopped(kind: str | None = None) -> bool:
    """Whether the worker makes nothing for a series of this kind; without one, the line itself."""
    return DRAMA_LINE_RETIRED and kind != RUNNING_SERIES_KIND


def shorts_line_stopped() -> bool:
    return SHORTS_LINE_RETIRED


def refuse_drama_line(kind: str | None = None) -> None:
    """409 for what would give the drama line work again; a brand story passes."""
    if drama_line_stopped(kind):
        raise AppError(409, DRAMA_CODE, DRAMA_DETAIL)


def refuse_shorts_line() -> None:
    """409 for what would start the Shorts line again; stopping it always works."""
    if shorts_line_stopped():
        raise AppError(409, SHORTS_CODE, SHORTS_DETAIL)
