from __future__ import annotations

import asyncio
import re
from datetime import UTC, datetime

from .github import EvidenceCompleteness, GitHubAPIError, GitHubClient
from .models import SearchRequest, SearchResponse, VetRequest, VetResponse
from .scoring import evaluate_issue


ISSUE_URL = re.compile(
    r"^https://github\.com/(?P<owner>[A-Za-z0-9_.-]+)/"
    r"(?P<repo>[A-Za-z0-9_.-]+)/issues/(?P<number>\d+)$"
)

SECURITY_TERMS = re.compile(
    r"\b(?:security|audit|vulnerability|exploit|pentest|bug\s*bounty|critical)\b",
    re.IGNORECASE,
)


class BountyVerdictService:
    def __init__(self, github: GitHubClient | None = None) -> None:
        self.github = github or GitHubClient()

    async def close(self) -> None:
        await self.github.close()

    async def vet(self, request: VetRequest) -> VetResponse:
        match = ISSUE_URL.match(request.issue_url)
        if not match:
            raise ValueError("Only canonical public GitHub issue URLs are supported")
        owner = match.group("owner")
        repo = match.group("repo")
        issue_number = int(match.group("number"))
        bundle = await self.github.issue_bundle(owner, repo, issue_number)
        issue, comments, timeline = bundle
        comments_status = bundle.completeness["comments"]
        timeline_status = bundle.completeness["timeline"]
        evidence_errors = [
            self._evidence_warning(name, status)
            for name, status in bundle.completeness.items()
            if not status.complete
        ]
        evaluated = evaluate_issue(
            issue,
            comments,
            timeline,
            claimed_reward=request.claimed_reward,
            comments_complete=comments_status.complete,
            timeline_complete=timeline_status.complete,
            evidence_errors=evidence_errors,
        )
        return VetResponse(
            title=issue.get("title") or "Untitled issue",
            repository=f"{owner}/{repo}",
            issue_number=issue_number,
            issue_url=issue.get("html_url") or request.issue_url,
            state=(issue.get("state") or "unknown").upper(),
            updated_at=datetime.fromisoformat(issue["updated_at"].replace("Z", "+00:00")),
            generated_at=datetime.now(UTC),
            evidence_status={
                "comments": self._serialize_evidence_status(comments_status),
                "timeline": self._serialize_evidence_status(timeline_status),
            },
            **evaluated,
        )

    @staticmethod
    def _serialize_evidence_status(status: EvidenceCompleteness) -> dict:
        return {
            "complete": status.complete,
            "pages_fetched": status.pages_fetched,
            "item_count": status.item_count,
            "reason": status.reason,
            "status_code": status.status_code,
            "retry_after_seconds": status.retry_after,
        }

    @staticmethod
    def _evidence_warning(name: str, status: EvidenceCompleteness) -> str:
        if status.reason == "page_limit":
            return (
                f"GitHub {name} evidence was truncated after "
                f"{status.pages_fetched} page(s)."
            )
        detail = f" HTTP {status.status_code}." if status.status_code else ""
        retry = (
            f" Retry after about {status.retry_after:.1f} seconds."
            if status.retry_after is not None
            else ""
        )
        return f"GitHub {name} evidence is incomplete.{detail}{retry}"

    async def search(self, request: SearchRequest) -> SearchResponse:
        results = await self.github.search_open_issues(request.query, limit=request.limit * 3)
        skipped: list[str] = []
        candidates: list[VetResponse] = []

        async def inspect(item: dict) -> VetResponse | None:
            title = item.get("title") or ""
            body = item.get("body") or ""
            url = item.get("html_url") or ""
            if request.exclude_security and SECURITY_TERMS.search(f"{title}\n{body}"):
                skipped.append(f"{url}: excluded security-related work")
                return None
            try:
                candidate = await self.vet(VetRequest(issue_url=url))
            except (GitHubAPIError, ValueError) as exc:
                skipped.append(f"{url}: {exc}")
                return None
            if request.min_reward_usd is not None:
                qualifying = any(
                    claim.currency in {"USD", "USDT", "USDC", "USDG"}
                    and claim.amount >= request.min_reward_usd
                    for claim in candidate.reward.claims
                )
                if not qualifying:
                    skipped.append(
                        f"{url}: no qualifying explicit USD/stablecoin amount"
                    )
                    return None
            return candidate

        inspected = await asyncio.gather(*(inspect(item) for item in results[: request.limit * 2]))
        candidates.extend(candidate for candidate in inspected if candidate is not None)
        verdict_rank = {"GO": 3, "CONDITIONAL": 2, "UNKNOWN": 1, "NO_GO": 0}
        candidates.sort(
            key=lambda item: (verdict_rank[item.verdict], item.claimability_score),
            reverse=True,
        )
        return SearchResponse(
            query=request.query,
            candidates=candidates[: request.limit],
            skipped=skipped[:20],
            generated_at=datetime.now(UTC),
        )
