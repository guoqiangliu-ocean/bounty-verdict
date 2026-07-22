from __future__ import annotations

from contextlib import asynccontextmanager
from math import ceil
from pathlib import Path

from fastapi import FastAPI, HTTPException, Request
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import HTMLResponse, JSONResponse

from . import __version__
from .github import GitHubAPIError
from .models import SearchRequest, SearchResponse, VetRequest, VetResponse
from .service import BountyVerdictService


STATIC_DIR = Path(__file__).parent / "static"


@asynccontextmanager
async def lifespan(app: FastAPI):
    app.state.service = BountyVerdictService()
    yield
    await app.state.service.close()


app = FastAPI(
    title="BountyVerdict API",
    version=__version__,
    description=(
        "Evidence-first Web3 bounty intelligence. Detect stale issues, active competition, "
        "and weak payment promises before an agent spends engineering time."
    ),
    lifespan=lifespan,
)

app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],
    allow_credentials=False,
    allow_methods=["GET", "POST"],
    allow_headers=["*"],
)


@app.middleware("http")
async def version_header(request: Request, call_next):
    response = await call_next(request)
    response.headers["X-BountyVerdict-Version"] = __version__
    return response


@app.exception_handler(GitHubAPIError)
async def github_error_handler(_: Request, exc: GitHubAPIError) -> JSONResponse:
    status = 429 if exc.status_code in {403, 429} else 502
    headers = None
    if status == 429 and exc.retry_after is not None:
        headers = {"Retry-After": str(max(0, ceil(exc.retry_after)))}
    return JSONResponse(
        status_code=status,
        headers=headers,
        content={
            "error": "github_upstream_error",
            "detail": str(exc),
            "retryable": status == 429,
            "retry_after_seconds": exc.retry_after,
        },
    )


@app.get("/", response_class=HTMLResponse, include_in_schema=False)
async def home() -> HTMLResponse:
    return HTMLResponse((STATIC_DIR / "index.html").read_text(encoding="utf-8"))


@app.get("/health", tags=["operations"])
async def health() -> dict[str, str]:
    return {"status": "ok", "service": "BountyVerdict", "version": __version__}


@app.post(
    "/v1/vet",
    response_model=VetResponse,
    tags=["bounty intelligence"],
    summary="Verify whether a GitHub bounty is worth pursuing",
)
async def vet_bounty(request: VetRequest, http_request: Request) -> VetResponse:
    try:
        return await http_request.app.state.service.vet(request)
    except ValueError as exc:
        raise HTTPException(status_code=422, detail=str(exc)) from exc


@app.post(
    "/v1/search",
    response_model=SearchResponse,
    tags=["bounty intelligence"],
    summary="Search and rank live GitHub bounty candidates",
)
async def search_bounties(request: SearchRequest, http_request: Request) -> SearchResponse:
    return await http_request.app.state.service.search(request)
