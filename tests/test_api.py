from fastapi.testclient import TestClient

from bountyverdict.github import GitHubAPIError
from bountyverdict.main import app


def test_home_and_health_are_available():
    with TestClient(app) as client:
        home = client.get("/")
        health = client.get("/health")

    assert home.status_code == 200
    assert "BountyVerdict" in home.text
    assert health.status_code == 200
    assert health.json()["status"] == "ok"
    assert health.headers["X-BountyVerdict-Version"]


def test_invalid_issue_url_is_rejected_before_github_request():
    with TestClient(app) as client:
        response = client.post("/v1/vet", json={"issue_url": "not-a-github-url"})

    assert response.status_code == 422


def test_docs_exposes_vet_and_search_operations():
    with TestClient(app) as client:
        response = client.get("/openapi.json")

    assert response.status_code == 200
    paths = response.json()["paths"]
    assert "/v1/vet" in paths
    assert "/v1/search" in paths


def test_github_rate_limit_is_returned_as_retryable_429():
    class FailingService:
        def __init__(self, wrapped):
            self.wrapped = wrapped

        async def vet(self, _request):
            raise GitHubAPIError(
                "GitHub rate limit was reached.",
                status_code=403,
                retry_after=60,
            )

        async def close(self):
            await self.wrapped.close()

    with TestClient(app) as client:
        client.app.state.service = FailingService(client.app.state.service)
        response = client.post(
            "/v1/vet",
            json={"issue_url": "https://github.com/acme/wallet/issues/7"},
        )

    assert response.status_code == 429
    assert response.json()["retryable"] is True
    assert response.json()["retry_after_seconds"] == 60
    assert response.headers["Retry-After"] == "60"
