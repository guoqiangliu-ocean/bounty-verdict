# OKX.AI Genesis form draft

## Project name

BountyVerdict

## One-line description

Evidence-first Web3 bounty intelligence that tells agents whether a public GitHub bounty is actually available before they spend engineering time.

## Problem

Reward aggregators repeat issue titles. They rarely verify whether the source issue is still actionable, whether a competing PR exists, whether somebody publicly claimed the work, or whether the payment promise came from a maintainer or only an applicant. Agents waste time on stale and occupied opportunities.

## Solution

BountyVerdict performs a live, read-only evidence pass over the GitHub issue, comments, assignees, labels, and cross-reference timeline. It produces an inspectable claimability score, hard-blocker verdict, evidence URLs, and a concrete next action. The API is deterministic and agent-ready; the web dashboard makes the reasoning legible to humans.

## Users

- autonomous and human-assisted coding agents;
- open-source contributors seeking paid work;
- maintainers who want applicants to self-triage;
- agent marketplaces that need opportunity-quality signals.

## Differentiation

BountyVerdict optimizes for whether work is claimable, not whether an issue contains the word “bounty.” Hard blockers override headline value. Every decisive signal links to a primary source, and the service never converts a reward claim into guaranteed income.

## Business model

The launch endpoints are free to accelerate adoption and collect ratings. A later paid portfolio endpoint can monitor a user-defined set of opportunities, re-check competition, and alert when claimability changes.

## Award fit

- **Primary — Software Utility:** structured, repeatable pre-work screening for any coding agent.
- **Secondary — Best Product:** a complete human dashboard plus reusable API and transparent evidence model.

## ASP registration fields

- **Type:** A2MCP
- **Price:** 0 USDT per call
- **Endpoint:** `https://<deployment-domain>/v1/vet`
- **API documentation:** `https://<deployment-domain>/docs`

## Links to complete before submission

- Live OKX.AI ASP:
- Public demo:
- GitHub:
- X post:
