from datetime import UTC, datetime

import httpx
import pytest

from bountyverdict.github import GitHubClient
from bountyverdict.models import SearchRequest, VetRequest, VetResponse
from bountyverdict.service import BountyVerdictService


@pytest.mark.asyncio
async def test_service_vets_a_mocked_live_bundle():
    def handler(request: httpx.Request) -> httpx.Response:
        path = request.url.path
        if path.endswith("/comments"):
            return httpx.Response(200, json=[])
        if path.endswith("/timeline"):
            return httpx.Response(200, json=[])
        return httpx.Response(
            200,
            json={
                "title": "[250 USDC] Add export command",
                "body": (
                    "Bounty requirements: add the command, tests, documentation, and open a PR. "
                    "The 250 USDC reward is paid when the implementation is merged."
                ),
                "state": "open",
                "html_url": "https://github.com/acme/wallet/issues/7",
                "updated_at": "2026-07-22T00:00:00Z",
                "labels": [{"name": "reward"}],
                "assignees": [],
            },
        )

    client = GitHubClient(transport=httpx.MockTransport(handler), cache_seconds=1)
    service = BountyVerdictService(client)
    response = await service.vet(
        VetRequest(issue_url="https://github.com/acme/wallet/issues/7")
    )
    await service.close()

    assert response.verdict == "GO"
    assert response.reward.amount == 250
    assert response.repository == "acme/wallet"


@pytest.mark.asyncio
async def test_pull_request_url_is_rejected_by_bundle():
    def handler(_: httpx.Request) -> httpx.Response:
        return httpx.Response(
            200,
            json={
                "title": "PR",
                "body": "",
                "state": "open",
                "html_url": "https://github.com/acme/wallet/pull/7",
                "updated_at": "2026-07-22T00:00:00Z",
                "labels": [],
                "assignees": [],
                "pull_request": {"url": "https://api.github.com/repos/acme/wallet/pulls/7"},
            },
        )

    client = GitHubClient(transport=httpx.MockTransport(handler), cache_seconds=1)
    service = BountyVerdictService(client)
    with pytest.raises(RuntimeError, match="pull request"):
        await service.vet(VetRequest(issue_url="https://github.com/acme/wallet/issues/7"))
    await service.close()


@pytest.mark.asyncio
async def test_incomplete_comments_fail_closed_and_surface_collection_status():
    def handler(request: httpx.Request) -> httpx.Response:
        path = request.url.path
        if path == "/repos/acme/wallet":
            return httpx.Response(
                200,
                json={"private": False, "visibility": "public"},
            )
        if path.endswith("/comments"):
            return httpx.Response(503, text="temporarily unavailable")
        if path.endswith("/timeline"):
            return httpx.Response(200, json=[])
        return httpx.Response(
            200,
            json={
                "title": "[250 USDC] Add export command",
                "body": "Bounty requirements and payout criteria are documented.",
                "state": "open",
                "html_url": "https://github.com/acme/wallet/issues/7",
                "updated_at": "2026-07-22T00:00:00Z",
                "labels": [{"name": "reward"}],
                "assignees": [],
            },
        )

    client = GitHubClient(
        transport=httpx.MockTransport(handler),
        max_retries=0,
        cache_seconds=1,
    )
    service = BountyVerdictService(client)
    response = await service.vet(
        VetRequest(issue_url="https://github.com/acme/wallet/issues/7")
    )
    await service.close()

    assert response.verdict == "UNKNOWN"
    assert response.evidence_status.comments.complete is False
    assert response.evidence_status.comments.status_code == 503
    assert response.evidence_status.timeline.complete is True
    assert any("comments evidence is incomplete" in item for item in response.warnings)


@pytest.mark.asyncio
async def test_search_orders_by_verdict_before_numeric_score():
    class SearchOnlyGitHub:
        async def search_open_issues(self, _query: str, *, limit: int):
            return [
                {
                    "title": "Blocked high score",
                    "body": "1000 USDC",
                    "html_url": "https://github.com/acme/wallet/issues/1",
                },
                {
                    "title": "Available lower score",
                    "body": "100 USDC",
                    "html_url": "https://github.com/acme/wallet/issues/2",
                },
            ][:limit]

        async def close(self):
            return None

    now = datetime.now(UTC)

    def response(number: int, verdict: str, score: int, amount: float) -> VetResponse:
        complete = {
            "complete": True,
            "pages_fetched": 1,
            "item_count": 0,
            "reason": "complete",
        }
        return VetResponse(
            verdict=verdict,
            claimability_score=score,
            title=f"Issue {number}",
            repository="acme/wallet",
            issue_number=number,
            issue_url=f"https://github.com/acme/wallet/issues/{number}",
            state="OPEN",
            updated_at=now,
            reward={
                "amount": amount,
                "currency": "USDC",
                "raw_matches": [f"{amount:g} USDC"],
                "claims": [
                    {"amount": amount, "currency": "USDC", "raw": f"{amount:g} USDC"}
                ],
                "source_grade": "repository_label",
            },
            competition={
                "assignee_count": 0,
                "linked_pull_request_count": 0,
                "worker_intent_count": 0,
                "comment_count": 0,
            },
            score={
                "availability": 35,
                "competition": 30,
                "payment_evidence": 20,
                "scope_and_freshness": 10,
                "total": score,
            },
            reasons=[],
            warnings=[],
            evidence=[],
            evidence_status={"comments": complete, "timeline": complete},
            next_action="Verify with the maintainer.",
            generated_at=now,
        )

    responses = {
        "https://github.com/acme/wallet/issues/1": response(1, "NO_GO", 95, 1000),
        "https://github.com/acme/wallet/issues/2": response(2, "GO", 50, 100),
    }
    service = BountyVerdictService(SearchOnlyGitHub())

    async def fake_vet(request: VetRequest) -> VetResponse:
        return responses[request.issue_url]

    service.vet = fake_vet
    result = await service.search(
        SearchRequest(query="crypto bounty", min_reward_usd=50, limit=2)
    )

    assert [candidate.verdict for candidate in result.candidates] == ["GO", "NO_GO"]
