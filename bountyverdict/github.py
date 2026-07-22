from __future__ import annotations

import asyncio
import os
import re
import time
from collections import OrderedDict
from dataclasses import dataclass
from datetime import UTC
from email.utils import parsedate_to_datetime
from typing import Any, Iterator, Literal
from urllib.parse import quote_plus, urlsplit

import httpx


Audience = Literal["authenticated", "public"]


class GitHubAPIError(RuntimeError):
    def __init__(
        self,
        message: str,
        *,
        status_code: int | None = None,
        retry_after: float | None = None,
    ) -> None:
        super().__init__(message)
        self.status_code = status_code
        self.retry_after = retry_after


@dataclass(slots=True)
class CachedPayload:
    value: Any
    headers: dict[str, str]


@dataclass(slots=True)
class CacheEntry:
    expires_at: float
    payload: CachedPayload


@dataclass(frozen=True, slots=True)
class EvidenceCompleteness:
    """Whether all available items for one evidence stream were read."""

    complete: bool
    pages_fetched: int
    item_count: int
    reason: Literal["complete", "page_limit", "request_error", "invalid_payload"]
    error: str | None = None
    status_code: int | None = None
    retry_after: float | None = None
    next_url: str | None = None


@dataclass(slots=True)
class PaginatedEvidence:
    items: list[dict[str, Any]]
    completeness: EvidenceCompleteness


@dataclass(slots=True)
class IssueBundle:
    """Issue evidence and collection status with legacy 3-item unpacking."""

    issue: dict[str, Any]
    comments: list[dict[str, Any]]
    timeline: list[dict[str, Any]]
    completeness: dict[str, EvidenceCompleteness]

    def __iter__(self) -> Iterator[Any]:
        yield self.issue
        yield self.comments
        yield self.timeline


_VISIBILITY_QUALIFIER = re.compile(
    r"(?<!\S)(?:is:(?:public|private)|visibility:(?:public|private|internal))(?!\S)",
    re.IGNORECASE,
)


class GitHubClient:
    """Bounded async GitHub REST client for public issue evidence."""

    def __init__(
        self,
        *,
        token: str | None = None,
        transport: httpx.AsyncBaseTransport | None = None,
        cache_seconds: int | None = None,
        cache_max_entries: int | None = None,
        max_concurrency: int | None = None,
        max_pages: int | None = None,
        max_retries: int | None = None,
        max_retry_wait_seconds: float | None = None,
    ) -> None:
        self.token = token if token is not None else os.getenv("GITHUB_TOKEN", "")
        self.cache_seconds = self._nonnegative_int(
            cache_seconds, "BOUNTYVERDICT_CACHE_SECONDS", 120
        )
        self.cache_max_entries = self._positive_int(
            cache_max_entries, "BOUNTYVERDICT_CACHE_MAX_ENTRIES", 256
        )
        self.max_pages = self._positive_int(
            max_pages, "BOUNTYVERDICT_GITHUB_MAX_PAGES", 3, maximum=10
        )
        concurrency = self._positive_int(
            max_concurrency, "BOUNTYVERDICT_GITHUB_MAX_CONCURRENCY", 4, maximum=16
        )
        self.max_retries = self._nonnegative_int(
            max_retries, "BOUNTYVERDICT_GITHUB_MAX_RETRIES", 2, maximum=5
        )
        self.max_retry_wait_seconds = self._nonnegative_float(
            max_retry_wait_seconds,
            "BOUNTYVERDICT_GITHUB_MAX_RETRY_WAIT_SECONDS",
            5.0,
        )
        self._semaphore = asyncio.Semaphore(concurrency)

        common_headers = {
            "Accept": "application/vnd.github+json",
            "X-GitHub-Api-Version": "2022-11-28",
            "User-Agent": "BountyVerdict/0.1",
        }
        authenticated_headers = dict(common_headers)
        if self.token:
            authenticated_headers["Authorization"] = f"Bearer {self.token}"
        options: dict[str, Any] = {
            "base_url": "https://api.github.com",
            "timeout": httpx.Timeout(20.0),
            "follow_redirects": True,
        }
        if transport is not None:
            options["transport"] = transport
        self._client = httpx.AsyncClient(headers=authenticated_headers, **options)
        # This separate client never inherits a token with private-repository access.
        self._public_client = httpx.AsyncClient(headers=common_headers, **options)
        self._cache: OrderedDict[str, CacheEntry] = OrderedDict()

    @staticmethod
    def _positive_int(
        supplied: int | None,
        env_name: str,
        default: int,
        *,
        maximum: int | None = None,
    ) -> int:
        value = supplied if supplied is not None else int(os.getenv(env_name, str(default)))
        if value <= 0:
            raise ValueError(f"{env_name} must be positive")
        return min(value, maximum) if maximum is not None else value

    @staticmethod
    def _nonnegative_int(
        supplied: int | None,
        env_name: str,
        default: int,
        *,
        maximum: int | None = None,
    ) -> int:
        value = supplied if supplied is not None else int(os.getenv(env_name, str(default)))
        if value < 0:
            raise ValueError(f"{env_name} must not be negative")
        return min(value, maximum) if maximum is not None else value

    @staticmethod
    def _nonnegative_float(
        supplied: float | None, env_name: str, default: float
    ) -> float:
        value = supplied if supplied is not None else float(os.getenv(env_name, str(default)))
        if value < 0:
            raise ValueError(f"{env_name} must not be negative")
        return value

    async def close(self) -> None:
        await asyncio.gather(self._client.aclose(), self._public_client.aclose())

    def _cache_get(self, key: str, now: float) -> CachedPayload | None:
        entry = self._cache.get(key)
        if entry is None:
            return None
        if entry.expires_at <= now:
            del self._cache[key]
            return None
        self._cache.move_to_end(key)
        return entry.payload

    def _cache_put(self, key: str, payload: CachedPayload, now: float) -> None:
        if self.cache_seconds == 0:
            return
        self._cache[key] = CacheEntry(now + self.cache_seconds, payload)
        self._cache.move_to_end(key)
        while len(self._cache) > self.cache_max_entries:
            self._cache.popitem(last=False)

    @staticmethod
    def _retry_delay(response: httpx.Response) -> float | None:
        retry_after = response.headers.get("retry-after")
        if retry_after:
            try:
                return max(0.0, float(retry_after))
            except ValueError:
                try:
                    parsed = parsedate_to_datetime(retry_after)
                    if parsed.tzinfo is None:
                        parsed = parsed.replace(tzinfo=UTC)
                    return max(0.0, parsed.timestamp() - time.time())
                except (TypeError, ValueError, OverflowError):
                    pass
        if response.headers.get("x-ratelimit-remaining") == "0":
            reset = response.headers.get("x-ratelimit-reset")
            if reset:
                try:
                    return max(0.0, float(reset) - time.time())
                except ValueError:
                    pass
        return None

    @staticmethod
    def _rate_limited(response: httpx.Response) -> bool:
        return response.status_code == 429 or (
            response.status_code == 403
            and (
                response.headers.get("x-ratelimit-remaining") == "0"
                or "rate limit" in response.text.lower()
                or "secondary rate" in response.text.lower()
            )
        )

    async def _get_payload(
        self, path: str, *, audience: Audience = "authenticated"
    ) -> CachedPayload:
        cache_key = f"{audience}:{path}"
        cached = self._cache_get(cache_key, time.monotonic())
        if cached is not None:
            return cached

        client = self._public_client if audience == "public" else self._client
        response: httpx.Response | None = None
        for attempt in range(self.max_retries + 1):
            try:
                async with self._semaphore:
                    response = await client.get(path)
            except httpx.HTTPError as exc:
                if attempt < self.max_retries:
                    delay = min(0.25 * (2**attempt), self.max_retry_wait_seconds)
                    await asyncio.sleep(delay)
                    continue
                raise GitHubAPIError(f"GitHub request failed: {exc}") from exc

            retry_delay = self._retry_delay(response)
            if self._rate_limited(response):
                if (
                    attempt < self.max_retries
                    and retry_delay is not None
                    and retry_delay <= self.max_retry_wait_seconds
                ):
                    await asyncio.sleep(retry_delay)
                    continue
                hint = (
                    f" Retry after about {retry_delay:.1f} seconds."
                    if retry_delay is not None
                    else ""
                )
                raise GitHubAPIError(
                    f"GitHub rate limit was reached.{hint}",
                    status_code=response.status_code,
                    retry_after=retry_delay,
                )

            if response.is_error:
                raise GitHubAPIError(
                    f"GitHub returned HTTP {response.status_code}: {response.text[:240]}",
                    status_code=response.status_code,
                )
            break

        if response is None:  # pragma: no cover
            raise GitHubAPIError("GitHub request produced no response")
        try:
            value = response.json()
        except ValueError as exc:
            raise GitHubAPIError(
                "GitHub returned invalid JSON", status_code=response.status_code
            ) from exc
        payload = CachedPayload(value=value, headers=dict(response.headers))
        self._cache_put(cache_key, payload, time.monotonic())
        return payload

    async def _get(
        self, path: str, *, audience: Audience = "authenticated"
    ) -> Any:
        return (await self._get_payload(path, audience=audience)).value

    @staticmethod
    def _next_page(headers: dict[str, str]) -> str | None:
        link = headers.get("link")
        if not link:
            return None
        for part in link.split(","):
            match = re.match(r'\s*<([^>]+)>;\s*rel="([^"]+)"', part)
            if match and match.group(2) == "next":
                parsed = urlsplit(match.group(1))
                if parsed.scheme and parsed.netloc.lower() != "api.github.com":
                    return None
                return f"{parsed.path}?{parsed.query}" if parsed.query else parsed.path
        return None

    async def _paginate_public_evidence(self, path: str) -> PaginatedEvidence:
        items: list[dict[str, Any]] = []
        pages_fetched = 0
        next_path: str | None = path
        while next_path is not None and pages_fetched < self.max_pages:
            try:
                payload = await self._get_payload(next_path, audience="public")
            except GitHubAPIError as exc:
                return PaginatedEvidence(
                    items,
                    EvidenceCompleteness(
                        complete=False,
                        pages_fetched=pages_fetched,
                        item_count=len(items),
                        reason="request_error",
                        error=str(exc),
                        status_code=exc.status_code,
                        retry_after=exc.retry_after,
                        next_url=next_path,
                    ),
                )
            if not isinstance(payload.value, list) or not all(
                isinstance(item, dict) for item in payload.value
            ):
                return PaginatedEvidence(
                    items,
                    EvidenceCompleteness(
                        complete=False,
                        pages_fetched=pages_fetched,
                        item_count=len(items),
                        reason="invalid_payload",
                        error="GitHub evidence endpoint returned a non-list payload",
                        next_url=next_path,
                    ),
                )
            items.extend(payload.value)
            pages_fetched += 1
            next_path = self._next_page(payload.headers)

        if next_path is not None:
            status = EvidenceCompleteness(
                complete=False,
                pages_fetched=pages_fetched,
                item_count=len(items),
                reason="page_limit",
                next_url=next_path,
            )
        else:
            status = EvidenceCompleteness(
                complete=True,
                pages_fetched=pages_fetched,
                item_count=len(items),
                reason="complete",
            )
        return PaginatedEvidence(items, status)

    async def issue_bundle(
        self, owner: str, repo: str, issue_number: int
    ) -> IssueBundle:
        repo_path = f"/repos/{owner}/{repo}"
        issue_path = f"{repo_path}/issues/{issue_number}"
        try:
            repository = await self._get(repo_path, audience="public")
        except GitHubAPIError as exc:
            if exc.status_code == 404:
                raise GitHubAPIError(
                    "The repository is not publicly accessible", status_code=404
                ) from exc
            raise
        if not isinstance(repository, dict) or repository.get("private") is True:
            raise GitHubAPIError("The repository is not publicly accessible")
        if str(repository.get("visibility", "public")).lower() != "public":
            raise GitHubAPIError("The repository is not public")

        try:
            issue = await self._get(issue_path, audience="public")
        except GitHubAPIError as exc:
            if exc.status_code == 404:
                raise GitHubAPIError(
                    "The issue is not publicly accessible", status_code=404
                ) from exc
            raise
        if not isinstance(issue, dict):
            raise GitHubAPIError("GitHub returned an invalid issue payload")
        if "pull_request" in issue:
            raise GitHubAPIError("The supplied URL points to a pull request, not an issue")

        comments, timeline = await asyncio.gather(
            self._paginate_public_evidence(f"{issue_path}/comments?per_page=100"),
            self._paginate_public_evidence(f"{issue_path}/timeline?per_page=100"),
        )
        return IssueBundle(
            issue=issue,
            comments=comments.items,
            timeline=timeline.items,
            completeness={
                "comments": comments.completeness,
                "timeline": timeline.completeness,
            },
        )

    async def search_open_issues(self, query: str, *, limit: int) -> list[dict[str, Any]]:
        safe_query = " ".join(_VISIBILITY_QUALIFIER.sub(" ", query).split())
        full_query = (
            f"{safe_query} in:title,body is:issue is:open archived:false is:public"
        ).strip()
        page_size = max(1, min(limit, 100))
        path = (
            f"/search/issues?q={quote_plus(full_query)}"
            f"&sort=updated&order=desc&per_page={page_size}"
        )
        payload = await self._get(path)
        if not isinstance(payload, dict) or not isinstance(payload.get("items", []), list):
            raise GitHubAPIError("GitHub returned an invalid search payload")
        return list(payload.get("items", []))[:limit]
