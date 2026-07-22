# BountyVerdict

**Know if a Web3 bounty is worth building before you build it.**

BountyVerdict turns a public GitHub issue into an evidence-backed decision. It checks whether the issue is actually open, detects assignees and work-intent comments, follows cross-referenced pull requests, grades the payment promise, and returns a structured `GO`, `CONDITIONAL`, `UNKNOWN`, or `NO_GO` verdict.

The service is read-only. It never changes repositories, touches wallets, or claims that payment is guaranteed.

## Why it exists

A large reward in an issue title is not the same as an available opportunity. Common failure modes include:

- the issue is still open but a competing implementation PR already exists;
- another contributor publicly claimed the work;
- the reward amount is stale or only mentioned by an applicant;
- the maintainer never stated payout criteria;
- a platform list is stale while the source issue is closed.

BountyVerdict makes those hidden costs visible before engineering time is spent.

## Product surfaces

- `POST /v1/vet` — verify one public GitHub issue.
- `POST /v1/search` — search and rank a small set of live candidates.
- `/` — interactive evidence dashboard.
- `/docs` — OpenAPI explorer for agents and developers.
- `/health` — deployment health check.

The reference Python service lives at the repository root. The competition-ready Cloudflare/A2MCP deployment lives in [`web/`](web/) and exposes the focused `/v1/vet`, `/docs`, `/openapi.json`, and `/health` surface used by the public demo.

## Example

```bash
curl -sS -X POST http://localhost:8000/v1/vet \
  -H "content-type: application/json" \
  -d '{"issue_url":"https://github.com/eigenwallet/core/issues/431","claimed_reward":"1 XMR"}'
```

The response includes the verdict, a 0–100 claimability score, reward evidence, linked pull requests, public work signals, evidence URLs, and a recommended next action.

## Run locally

```bash
python -m venv .venv
# Windows: .venv\Scripts\activate
# macOS/Linux: source .venv/bin/activate
python -m pip install -r requirements-dev.txt
uvicorn bountyverdict.main:app --reload
```

Open `http://127.0.0.1:8000`.

An optional `GITHUB_TOKEN` increases limits for the public search endpoint. Direct issue vetting deliberately uses a separate unauthenticated client and verifies that the repository is public, so a token with private-repository access cannot expose private issue data through this service.

## Test

```bash
pytest -q
ruff check .
```

## Free deployment

The repository includes a Vercel Python entry point and `vercel.json`.

1. Import the repository into a Vercel Hobby account.
2. Add an optional read-only `GITHUB_TOKEN` environment variable.
3. Deploy. Vercel supplies the public HTTPS domain required by OKX.AI.
4. Verify `GET /health` and `POST /v1/vet` before registering the service.

Docker deployment is also supported:

```bash
docker build -t bounty-verdict .
docker run --rm -p 8000:8000 bounty-verdict
```

## Scoring model

The score is intentionally inspectable:

| Component | Maximum | Examples |
|---|---:|---|
| Availability | 35 | Source issue is open |
| Competition | 30 | No assignee, linked PR, or public work signal |
| Payment evidence | 25 | Explicit amount, bounty label, payout statement |
| Scope and freshness | 10 | Concrete acceptance criteria and recent activity |

Hard blockers override the numeric score. A closed issue, an assignee, an unresolved maintainer hold, public work intent, or an active linked implementation PR produces `NO_GO`. Closed historical PRs produce `CONDITIONAL`. If comments or timeline evidence is incomplete, the engine fails closed with `UNKNOWN`. A `GO` still means “ask the maintainer to confirm before work,” not “payment is guaranteed.”

## Current boundaries

- GitHub public issues only in the MVP.
- The search endpoint is deliberately capped to protect public API limits.
- Volatile-token rewards are reported in their native currency and are not silently converted.
- Comments and timeline evidence are paginated with a bounded request budget. Any truncation or upstream failure is explicit in `evidence_status` and prevents `GO`.
- Reward amounts from ordinary applicants are retained only as ignored/unverified warnings; maintainer, repository-label, or trusted-platform evidence is required for a verified amount.
- Search ranks by verdict before score, so a numerically strong `NO_GO` cannot outrank a viable candidate.
- The engine does not assess code difficulty or guarantee legal eligibility.

## OKX.AI Genesis

BountyVerdict is designed as a free A2MCP/API service for the Software Utility category. It is also a candidate for Best Product because the web experience exposes every decision and primary-source link instead of hiding them behind a model-generated recommendation.

See `submission/` for the proposed marketplace listing, demo script, and campaign copy.

## License

MIT
