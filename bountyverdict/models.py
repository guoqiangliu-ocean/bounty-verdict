from __future__ import annotations

from datetime import datetime
from typing import Literal

from pydantic import BaseModel, Field, field_validator


Verdict = Literal["GO", "CONDITIONAL", "NO_GO", "UNKNOWN"]


class VetRequest(BaseModel):
    issue_url: str = Field(
        ...,
        examples=["https://github.com/eigenwallet/core/issues/431"],
        description="A public GitHub issue URL. Pull request URLs are not accepted.",
    )
    claimed_reward: str | None = Field(
        default=None,
        max_length=120,
        examples=["1 XMR"],
        description="Optional reward claim to cross-check against the issue evidence.",
    )

    @field_validator("issue_url")
    @classmethod
    def validate_issue_url(cls, value: str) -> str:
        value = value.strip()
        if not value.startswith("https://github.com/") or "/issues/" not in value:
            raise ValueError("issue_url must be a public GitHub issue URL")
        return value.rstrip("/")


class SearchRequest(BaseModel):
    query: str = Field(
        default="crypto bounty",
        min_length=2,
        max_length=160,
        description="Keywords added to a GitHub issue search.",
    )
    min_reward_usd: float | None = Field(
        default=None,
        ge=0,
        le=1_000_000,
        description="Minimum explicit USD/stablecoin amount. Volatile tokens are not converted.",
    )
    exclude_security: bool = Field(
        default=True,
        description="Exclude security audit and vulnerability-reporting work.",
    )
    limit: int = Field(default=3, ge=1, le=5)


class RewardClaim(BaseModel):
    amount: float
    currency: str
    raw: str


class RewardEvidence(BaseModel):
    amount: float | None = None
    currency: str | None = None
    raw_matches: list[str] = Field(default_factory=list)
    claims: list[RewardClaim] = Field(default_factory=list)
    source_grade: Literal[
        "maintainer", "repository_label", "platform", "unverified", "none"
    ] = "none"
    source_urls: list[str] = Field(default_factory=list)
    claimed_reward: str | None = None
    claim_matches_issue: bool | None = None


class EvidenceItem(BaseModel):
    kind: str
    label: str
    url: str
    observed_at: datetime | None = None


class CompetitionSignals(BaseModel):
    assignee_count: int
    linked_pull_request_count: int
    historical_pull_request_count: int = 0
    worker_intent_count: int
    comment_count: int
    linked_pull_requests: list[str] = Field(default_factory=list)
    historical_pull_requests: list[str] = Field(default_factory=list)
    worker_intent_urls: list[str] = Field(default_factory=list)


class ScoreBreakdown(BaseModel):
    availability: int
    competition: int
    payment_evidence: int
    scope_and_freshness: int
    total: int


class EvidenceStreamStatus(BaseModel):
    complete: bool
    pages_fetched: int
    item_count: int
    reason: str
    status_code: int | None = None
    retry_after_seconds: float | None = None


class EvidenceCollectionStatus(BaseModel):
    comments: EvidenceStreamStatus
    timeline: EvidenceStreamStatus


class VetResponse(BaseModel):
    verdict: Verdict
    claimability_score: int = Field(ge=0, le=100)
    title: str
    repository: str
    issue_number: int
    issue_url: str
    state: str
    updated_at: datetime
    reward: RewardEvidence
    competition: CompetitionSignals
    score: ScoreBreakdown
    reasons: list[str]
    warnings: list[str]
    evidence: list[EvidenceItem]
    evidence_status: EvidenceCollectionStatus
    next_action: str
    generated_at: datetime
    disclaimer: str = (
        "GO means the evidence supports contacting the maintainer before work. "
        "It is not a payment guarantee."
    )


class SearchResponse(BaseModel):
    query: str
    candidates: list[VetResponse]
    skipped: list[str]
    generated_at: datetime
