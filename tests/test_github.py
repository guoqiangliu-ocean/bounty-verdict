from __future__ import annotations

import asyncio
import time

import httpx
import pytest

from bountyverdict.github import GitHubAPIError, GitHubClient


REPO_PATH = "/repos/acme/wallet"
ISSUE_PATH = f"{REPO_PATH}/issues/7"


def _repo() -> dict:
    return {"full_name": "acme/wallet", "private": False, "visibility": "public"}


def _issue() -> dict:
    return {
        "title": "Public bounty",
        "state": "open",
        "html_url": "https://github.com/acme/wallet/issues/7",
    }


@pytest.mark.asyncio
async def test_issue_bundle_preserves_failed_evidence_metadata_and_uses_no_token():
    observed_authorization: list[str | None] = []

    def handler(request: httpx.Request) -> httpx.Response:
        observed_authorization.append(request.headers.get("authorization"))
        if request.url.path == REPO_PATH:
            return httpx.Response(200, json=_repo())
        if request.url.path == ISSUE_PATH:
            return httpx.Response(200, json=_issue())
        if request.url.path.endswith("/comments"):
            return httpx.Response(503, text="temporarily unavailable")
        if request.url.path.endswith("/timeline"):
            return httpx.Response(200, json=[])
        raise AssertionError(f"unexpected path: {request.url}")

    client = GitHubClient(
        token="private-capable-token",
        transport=httpx.MockTransport(handler),
        max_retries=0,
    )
    bundle = await client.issue_bundle("acme", "wallet", 7)
    await client.close()

    issue, comments, timeline = bundle
    assert issue["title"] == "Public bounty"
    assert comments == []
    assert timeline == []
    assert bundle.completeness["comments"].complete is False
    assert bundle.completeness["comments"].reason == "request_error"
    assert bundle.completeness["comments"].status_code == 503
    assert "HTTP 503" in (bundle.completeness["comments"].error or "")
    assert bundle.completeness["timeline"].complete is True
    assert observed_authorization and all(value is None for value in observed_authorization)


@pytest.mark.asyncio
async def test_evidence_pagination_is_bounded_and_reports_truncation():
    def handler(request: httpx.Request) -> httpx.Response:
        if request.url.path == REPO_PATH:
            return httpx.Response(200, json=_repo())
        if request.url.path == ISSUE_PATH:
            return httpx.Response(200, json=_issue())
        if request.url.path.endswith("/timeline"):
            return httpx.Response(200, json=[])
        if request.url.path.endswith("/comments"):
            page = int(request.url.params.get("page", "1"))
            next_page = page + 1
            link = (
                f'<https://api.github.com{ISSUE_PATH}/comments?per_page=100&page={next_page}>; '
                'rel="next"'
            )
            return httpx.Response(200, json=[{"id": page}], headers={"Link": link})
        raise AssertionError(f"unexpected path: {request.url}")

    client = GitHubClient(
        transport=httpx.MockTransport(handler),
        max_pages=2,
        max_retries=0,
    )
    bundle = await client.issue_bundle("acme", "wallet", 7)
    await client.close()

    assert [comment["id"] for comment in bundle.comments] == [1, 2]
    status = bundle.completeness["comments"]
    assert status.complete is False
    assert status.reason == "page_limit"
    assert status.pages_fetched == 2
    assert status.item_count == 2
    assert status.next_url and "page=3" in status.next_url


@pytest.mark.asyncio
async def test_search_removes_private_qualifiers_and_forces_public():
    observed_query = ""
    observed_authorization = ""

    def handler(request: httpx.Request) -> httpx.Response:
        nonlocal observed_query, observed_authorization
        observed_query = request.url.params["q"]
        observed_authorization = request.headers.get("authorization", "")
        return httpx.Response(200, json={"items": []})

    client = GitHubClient(
        token="search-token",
        transport=httpx.MockTransport(handler),
        max_retries=0,
    )
    await client.search_open_issues(
        "crypto is:private visibility:internal is:public", limit=5
    )
    await client.close()

    assert "is:private" not in observed_query
    assert "visibility:internal" not in observed_query
    assert observed_query.count("is:public") == 1
    assert observed_authorization == "Bearer search-token"


@pytest.mark.asyncio
async def test_private_or_nonpublic_repo_is_rejected_before_issue_fetch():
    requested_paths: list[str] = []

    def handler(request: httpx.Request) -> httpx.Response:
        requested_paths.append(request.url.path)
        assert request.headers.get("authorization") is None
        return httpx.Response(
            200,
            json={"full_name": "acme/wallet", "private": True, "visibility": "private"},
        )

    client = GitHubClient(
        token="private-capable-token",
        transport=httpx.MockTransport(handler),
        max_retries=0,
    )
    with pytest.raises(GitHubAPIError, match="not publicly accessible"):
        await client.issue_bundle("acme", "wallet", 7)
    await client.close()

    # The repository probe is anonymous and no issue content is fetched after rejection.
    assert requested_paths == [REPO_PATH]


@pytest.mark.asyncio
async def test_retry_after_zero_is_honored():
    attempts = 0

    def handler(_: httpx.Request) -> httpx.Response:
        nonlocal attempts
        attempts += 1
        if attempts == 1:
            return httpx.Response(429, headers={"Retry-After": "0"})
        return httpx.Response(200, json={"items": []})

    client = GitHubClient(
        transport=httpx.MockTransport(handler),
        max_retries=1,
        max_retry_wait_seconds=0,
    )
    assert await client.search_open_issues("crypto", limit=1) == []
    await client.close()
    assert attempts == 2


@pytest.mark.asyncio
async def test_rate_reset_too_far_away_is_metadata_not_a_long_sleep():
    def handler(request: httpx.Request) -> httpx.Response:
        if request.url.path == REPO_PATH:
            return httpx.Response(200, json=_repo())
        if request.url.path == ISSUE_PATH:
            return httpx.Response(200, json=_issue())
        if request.url.path.endswith("/comments"):
            return httpx.Response(
                403,
                text="API rate limit exceeded",
                headers={
                    "X-RateLimit-Remaining": "0",
                    "X-RateLimit-Reset": str(int(time.time()) + 60),
                },
            )
        return httpx.Response(200, json=[])

    client = GitHubClient(
        transport=httpx.MockTransport(handler),
        max_retries=2,
        max_retry_wait_seconds=0.01,
    )
    bundle = await client.issue_bundle("acme", "wallet", 7)
    await client.close()

    status = bundle.completeness["comments"]
    assert status.reason == "request_error"
    assert status.status_code == 403
    assert status.retry_after is not None and status.retry_after > 1


@pytest.mark.asyncio
async def test_cache_is_lru_bounded():
    calls: list[str] = []

    def handler(request: httpx.Request) -> httpx.Response:
        calls.append(request.url.path)
        return httpx.Response(200, json={"path": request.url.path})

    client = GitHubClient(
        transport=httpx.MockTransport(handler),
        cache_seconds=60,
        cache_max_entries=2,
        max_retries=0,
    )
    await client._get("/one")
    await client._get("/two")
    await client._get("/one")  # refresh /one's LRU position without another request
    await client._get("/three")

    assert calls == ["/one", "/two", "/three"]
    assert len(client._cache) == 2
    assert "authenticated:/one" in client._cache
    assert "authenticated:/two" not in client._cache
    await client.close()


class _CountingTransport(httpx.AsyncBaseTransport):
    def __init__(self) -> None:
        self.active = 0
        self.maximum_active = 0

    async def handle_async_request(self, request: httpx.Request) -> httpx.Response:
        self.active += 1
        self.maximum_active = max(self.maximum_active, self.active)
        await asyncio.sleep(0.01)
        self.active -= 1
        return httpx.Response(200, json={"path": request.url.path})


@pytest.mark.asyncio
async def test_client_caps_concurrent_requests():
    transport = _CountingTransport()
    client = GitHubClient(
        transport=transport,
        max_concurrency=2,
        max_retries=0,
        cache_seconds=0,
    )
    await asyncio.gather(*(client._get(f"/item/{index}") for index in range(8)))
    await client.close()

    assert transport.maximum_active == 2
