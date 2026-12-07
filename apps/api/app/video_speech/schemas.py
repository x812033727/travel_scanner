from __future__ import annotations

from datetime import datetime
from typing import Annotated, Any, Literal
from uuid import UUID

from pydantic import BaseModel, ConfigDict, Field, StringConstraints, model_validator

# One Latin-script word from the pronunciation dictionary, as the script spells it: "Go",
# "MMLU-Pro", "p95". No spaces and only a few joiners, so a hint cannot carry a sentence.
HintTerm = Annotated[
    str, StringConstraints(min_length=1, max_length=40, pattern=r"^[A-Za-z0-9][A-Za-z0-9.+#'_-]*$")
]


class SpeechPartIn(BaseModel):
    model_config = ConfigDict(extra="forbid")
    text: str = Field(min_length=1, max_length=1500)
    # The spoken form of a dictionary term, e.g. "L L M" for "LLM"; becomes <sub alias>.
    alias: str | None = Field(default=None, min_length=1, max_length=200)


class SpeechSegmentIn(BaseModel):
    model_config = ConfigDict(extra="forbid")
    parts: list[SpeechPartIn] = Field(min_length=1, max_length=200)
    break_after_ms: int = Field(default=0, ge=0, le=5000)


class VideoBudgetAttribution(BaseModel):
    """Optional project attribution carried by the video tool's paid routes.

    Pilots are identified by exact slug in the budget service. A caller that supplies an
    attribution must keep its operation UUID with it across transport retries.
    """

    video_slug: str | None = Field(default=None, pattern=r"^[a-z0-9][a-z0-9-]{1,99}$")
    operation_id: UUID | None = None

    @model_validator(mode="after")
    def _complete_attribution(self) -> VideoBudgetAttribution:
        if (self.video_slug is None) != (self.operation_id is None):
            raise ValueError("video_slug and operation_id must be supplied together")
        return self


class SpeechRequest(VideoBudgetAttribution):
    model_config = ConfigDict(extra="forbid")
    # An Azure voice name, "gemini:<voice>" for Gemini or "minimax:<voice id>" for MiniMax.
    voice: str = Field(min_length=3, max_length=90)
    # Azure, and MiniMax as its speed; Gemini takes its pace from the style.
    rate: str = Field(default="+0%", pattern=r"^[+-]\d{1,2}%$")
    # Gemini only: how to deliver, e.g. "relaxed, like explaining to a friend".
    style: str | None = Field(default=None, min_length=1, max_length=400)
    # Gemini or MiniMax: one of that provider's models; its default model when omitted.
    model: str | None = Field(default=None, min_length=3, max_length=60)
    segments: list[SpeechSegmentIn] = Field(min_length=1, max_length=200)


class SpeechStatus(BaseModel):
    configured: bool
    region: str | None
    voices: list[str]
    output_format: str
    max_request_characters: int
    monthly_limit: int
    used: int | None
    remaining: int | None
    # Gemini narration: available when the site's Gemini key is set. Its month counts text
    # characters, separately from Azure's billable characters.
    gemini_configured: bool = False
    gemini_models: list[str] = []
    gemini_voices: list[str] = []
    gemini_monthly_limit: int = 0
    gemini_used: int | None = None
    # MiniMax narration: available when the site's MiniMax key is set; its own month of text
    # characters.
    minimax_configured: bool = False
    minimax_models: list[str] = []
    minimax_voices: list[str] = []
    minimax_monthly_limit: int = 0
    minimax_used: int | None = None


class MiniMaxQuotaOut(BaseModel):
    # When the server asked, and the host it asked (www.minimax.io or www.minimaxi.com).
    checked_at: datetime
    host: str
    # MiniMax's own answer without base_resp, bounded (app/video_speech/minimax.py ``bounded``):
    # no official page names its fields, so they are passed on as MiniMax wrote them.
    quota: dict[str, Any]
    # Every M Plan key the site shares calls out among (app.ai.minimax_pool), the first one
    # first: its place in the list, the last four characters of its fingerprint, and its answer
    # or why there is none. ``quota`` above stays the first key's.
    accounts: list[dict[str, Any]] = Field(default_factory=list)


class VideoToolTokenCreate(BaseModel):
    model_config = ConfigDict(extra="forbid")
    name: str = Field(min_length=1, max_length=80)
    # May this token also fetch a Colab account's CLI credentials (/admin/ai-accounts)?
    colab_access: bool = False
    # May this token also ask the site to start and stop RunPod GPU pods (app.video_runpod)?
    runpod_access: bool = False
    # May this token also call Google Flow & Flow Music MCP through the site (app.video_flow_mcp)?
    flow_access: bool = False
    # May this token read Google Ads automation health/picks/reports (app.video_ads)?
    ads_read_access: bool = False
    # May this token mutate Google Ads campaigns within server guardrails (app.video_ads)?
    ads_operate_access: bool = False


class VideoToolTokenView(BaseModel):
    id: UUID
    name: str
    token_prefix: str
    created_at: datetime
    last_used_at: datetime | None
    revoked_at: datetime | None
    colab_access: bool = False
    runpod_access: bool = False
    flow_access: bool = False
    ads_read_access: bool = False
    ads_operate_access: bool = False


class VideoToolTokenCreated(VideoToolTokenView):
    # Shown once. Only its SHA-256 is kept.
    token: str


class PairingStartIn(BaseModel):
    model_config = ConfigDict(extra="forbid")
    # Shown to the owner next to the code, so they can tell their own machine's request apart.
    client_name: str = Field(default="", max_length=60)
    # The tool also wants a Colab account's credentials; the owner sees this before allowing.
    colab: bool = False
    # The tool also wants to start RunPod GPU pods through the site; shown the same way.
    runpod: bool = False
    # The tool also wants to call Google Flow & Flow Music MCP through the site.
    flow: bool = False


class PairingStarted(BaseModel):
    # The tool's secret for polling; never shown to the owner.
    device_code: str
    # What the owner compares on the admin card, as XXXX-XXXX.
    user_code: str
    # Relative to the site, so the tool builds the link from the site it already talks to.
    verification_path: str
    expires_in: int
    interval: int


class PairingPollIn(BaseModel):
    model_config = ConfigDict(extra="forbid")
    device_code: str = Field(min_length=40, max_length=60)


class PairingPollOut(BaseModel):
    status: Literal["pending", "approved", "denied", "expired"]
    interval: int
    # Only with "approved", and only on the one poll that collects it.
    token: str | None = None
    token_name: str | None = None


class PairingView(BaseModel):
    user_code: str
    client_name: str
    client_ip: str
    created_at: datetime
    expires_at: datetime
    status: Literal["pending", "approved", "denied"]
    colab: bool = False
    runpod: bool = False
    flow: bool = False


# The languages a track is read in: the narration's zh-TW, and the dubs' (docs/videos/DUBS.md),
# es, pt, id, vi and th among them since 2026-10-20 (tools/video/core/schema.mjs
# DUB_TARGET_LOCALES).
TrackLanguage = Literal["zh-TW", "en", "ja", "ko", "es", "pt", "id", "vi", "th"]


class TranscribeIn(VideoBudgetAttribution):
    model_config = ConfigDict(extra="forbid")
    # One narrated line as a base64 WAV; the tool sends 16 kHz mono, a few seconds long.
    audio: str = Field(min_length=64, max_length=2_800_000)
    # The English words the line says. Without them the transcriber hears a lone "Go" in
    # Mandarin as 狗 or 各, and the check flags a line the voice read correctly.
    terms: list[HintTerm] = Field(default_factory=list, max_length=20)
    # What language the clip is read in; the transcript comes back in that language's script.
    language: TrackLanguage = "zh-TW"


class TranscribeOut(BaseModel):
    text: str


class JudgeLineIn(BaseModel):
    model_config = ConfigDict(extra="forbid")
    id: str = Field(pattern=r"^[a-z0-9]{4,8}$")
    intended: str = Field(min_length=1, max_length=400)
    spoken_form: str = Field(min_length=1, max_length=400)
    heard: str = Field(max_length=800)


class JudgeIn(VideoBudgetAttribution):
    model_config = ConfigDict(extra="forbid")
    lines: list[JudgeLineIn] = Field(min_length=1, max_length=40)
    # Goes into Jev's state, so it reads the lines as that language rather than as Mandarin.
    language: TrackLanguage = "zh-TW"
    # A dub is a translation read aloud: Jev asks whether it keeps what the line says, not
    # whether every word is the script's (checking.DUB_JUDGE_INSTRUCTIONS). The narration stays
    # word for word.
    track: Literal["narration", "dub"] = "narration"


class JudgeResult(BaseModel):
    id: str
    # Jev's probability that the recording says the intended words.
    noul: float


class JudgeOut(BaseModel):
    results: list[JudgeResult]


class AlignIn(VideoBudgetAttribution):
    """One phrase to time, either as audio already made or as speech still to be made."""

    model_config = ConfigDict(extra="forbid")
    # The phrase as written, what the captions show; required with `audio`, and with `speech`
    # it must spell the segments' text.
    text: str | None = Field(default=None, min_length=1, max_length=1500)
    language: TrackLanguage = "zh-TW"
    # The phrase as a base64 WAV, already synthesized: what the CPU aligner times.
    audio: str | None = Field(default=None, min_length=64, max_length=2_800_000)
    # Instead of audio: synthesize this with an Azure voice and answer with its word boundaries
    # beside the WAV, in one paid call. The same body as POST /video/speech.
    speech: SpeechRequest | None = None

    @model_validator(mode="after")
    def _one_source(self) -> AlignIn:
        if (self.audio is None) == (self.speech is None):
            raise ValueError("send exactly one of audio and speech")
        if self.audio is not None and self.text is None:
            raise ValueError("text is required with audio")
        if self.speech is not None and self.speech.video_slug is not None:
            if (
                self.speech.video_slug != self.video_slug
                or self.speech.operation_id != self.operation_id
            ):
                raise ValueError("align attribution must match its speech attribution")
        return self


class CharTimingOut(BaseModel):
    # One written unit: a CJK character, a Latin word or number, a punctuation mark.
    text: str
    start_ms: int
    end_ms: int


class AlignOut(BaseModel):
    # "azure": the voice's own word boundaries; "aligned": the server's CPU aligner.
    source: Literal["aligned", "azure"]
    chars: list[CharTimingOut]
    # The voice (azure) or the aligner (aligned) the times came from.
    model: str
    # With `speech` only: the WAV it made, base64, and the characters charged for it.
    audio: str | None = None
    billable_characters: int | None = None
