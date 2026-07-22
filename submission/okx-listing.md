# Proposed OKX.AI listing

## ASP name

BountyVerdict

## Short description

Know if a Web3 GitHub bounty is worth building before you build it. BountyVerdict checks live issue state, assignees, linked pull requests, public work signals, reward evidence, and freshness, then returns an evidence-linked GO, CONDITIONAL, or NO-GO decision.

## Category

Software Services

## Service 1

**Name:** Verify a GitHub Bounty

**Description:** Provide a public GitHub issue URL and, optionally, a claimed reward. Returns a deterministic claimability score, active-competition signals, payment-evidence grade, primary-source links, and the safest next action. Read-only. A GO is not a payment guarantee and still requires maintainer confirmation.

**Price:** 0 USDT during launch

**Endpoint:** `https://<deployment-domain>/v1/vet`

**Method:** POST

**Example input:**

```json
{
  "issue_url": "https://github.com/eigenwallet/core/issues/431",
  "claimed_reward": "1 XMR"
}
```

## Service 2

**Name:** Discover Claimable Web3 Bounties

**Description:** Search live GitHub issues using skill, currency, or ecosystem keywords. Filters security work when requested and ranks candidates by availability, competition, payment evidence, and freshness. Returns structured evidence rather than unverified recommendations.

**Price:** 0 USDT during launch

**Endpoint:** `https://<deployment-domain>/v1/search`

**Method:** POST

**Example input:**

```json
{
  "query": "USDC bounty blockchain",
  "min_reward_usd": 100,
  "exclude_security": true,
  "limit": 3
}
```

## Review notes

- Both endpoints return HTTP 200 JSON without x402 because they are free launch services.
- Public HTTPS deployment is required before registration.
- No wallet, signing, repository write, or private GitHub data is requested.
- `/health` returns deployment status and `/docs` exposes the OpenAPI schema.

