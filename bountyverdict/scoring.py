from __future__ import annotations

import re
from dataclasses import dataclass
from datetime import UTC, datetime
from typing import Any

from .models import (
    CompetitionSignals,
    EvidenceItem,
    RewardEvidence,
    ScoreBreakdown,
)


REWARD_PATTERNS = (
    re.compile(
        r"(?P<currency>USDT|USDC|USDG|DAI|USD|XMR|BTC|ETH|SOL|ERG|"
        r"ZEN|DASH|CFX|ALGO|XLM|DOT|ADA|AVAX|\$)\s*"
        r"(?P<amount>\d[\d,]*(?:\.\d+)?)\s*(?P<suffix>[kKmM])?",
        re.IGNORECASE,
    ),
    re.compile(
        r"(?P<amount>\d[\d,]*(?:\.\d+)?)\s*(?P<suffix>[kKmM])?\s*"
        r"(?P<currency>USDT|USDC|USDG|DAI|USD|XMR|BTC|ETH|SOL|ERG|"
        r"ZEN|DASH|CFX|ALGO|XLM|DOT|ADA|AVAX)\b",
        re.IGNORECASE,
    ),
)

WORKER_INTENT = re.compile(
    r"\b(?:i(?:'m| am| will be| have been)\s+(?:working|starting)|"
    r"i\s+(?:have\s+)?started|started\s+(?:working|work|this|the bounty)|"
    r"i(?:'d| would)\s+like\s+to\s+(?:work|take|claim|implement)|"
    r"i\s+(?:want|plan|intend)\s+to\s+(?:work|start|take|claim|implement)|"
    r"can\s+i\s+(?:work|take|claim)|"
    r"claim(?:ing)?\s+(?:this|the bounty)|"
    r"taking\s+(?:this|the bounty)|implementation\s+(?:is\s+)?underway|"
    r"(?:i|we)(?:'ve| have)\s+(?:opened|submitted)\s+(?:a\s+)?(?:pr|pull request)|"
    r"(?:my|our)\s+draft\s+(?:pr|pull request))\b",
    re.IGNORECASE,
)

PAYMENT_WORDS = re.compile(
    r"\b(?:bounty|reward|payout|paid|payment|escrow|award(?:ed)?)\b",
    re.IGNORECASE,
)

REWARD_CHANGE_WORDS = re.compile(
    r"\b(?:bump(?:ing|ed)?|increase(?:d|ing)?|add(?:ed|ing)?|"
    r"confirm(?:ed|ing)?|amount|bounty|reward|payout|pay(?:ment|ing|s|ed)?)\b",
    re.IGNORECASE,
)

SCOPE_WORDS = re.compile(
    r"\b(?:acceptance criteria|deliverables?|requirements?|must|should|"
    r"definition of done|completion|payout criteria)\b",
    re.IGNORECASE,
)

TRUSTED_PAYMENT_ACTORS = {
    "algora-pbc",
    "algoraio",
    "github-actions",
    "grantfox-app",
    "bountysource",
}

MAINTAINER_ASSOCIATIONS = {"OWNER", "MEMBER", "COLLABORATOR"}

HOLD_WORDS = re.compile(
    r"\b(?:on hold|not (?:yet )?ready|do not (?:start|work)|not accepting|"
    r"blocked until|waiting (?:for|on)|once .{0,80}?mature enough|"
    r"before (?:work|implementation) can start)\b",
    re.IGNORECASE | re.DOTALL,
)

RELEASE_WORDS = re.compile(
    r"\b(?:now claimable|claimable by|ready for implementation|"
    r"work can (?:now )?start|feel free to (?:start|work)|"
    r"attaching (?:a )?bounty .{0,40}?now)\b",
    re.IGNORECASE | re.DOTALL,
)


@dataclass(slots=True)
class RewardClaimData:
    amount: float
    currency: str
    raw: str


@dataclass(slots=True)
class ParsedReward:
    amount: float | None
    currency: str | None
    raw_matches: list[str]
    claims: list[RewardClaimData]


@dataclass(slots=True)
class RewardSelection:
    parsed: ParsedReward
    source_grade: str
    source_urls: list[str]
    ignored_untrusted_matches: list[str]


def parse_reward_claims(text: str) -> list[RewardClaimData]:
    discovered: list[tuple[int, RewardClaimData]] = []
    for pattern in REWARD_PATTERNS:
        for match in pattern.finditer(text or ""):
            raw = match.group(0).strip().rstrip(",")
            amount_text = match.group("amount").rstrip(",")
            amount = float(amount_text.replace(",", ""))
            suffix = (match.groupdict().get("suffix") or "").lower()
            if suffix == "k":
                amount *= 1_000
            elif suffix == "m":
                amount *= 1_000_000
            currency = match.group("currency").upper()
            if currency == "$":
                currency = "USD"
            discovered.append(
                (match.start(), RewardClaimData(amount, currency, raw))
            )

    claims: list[RewardClaimData] = []
    seen: set[tuple[float, str, str]] = set()
    for _, claim in sorted(discovered, key=lambda item: item[0]):
        key = (claim.amount, claim.currency, claim.raw.lower())
        if key not in seen:
            seen.add(key)
            claims.append(claim)
    return claims


def parse_rewards(text: str) -> ParsedReward:
    claims = parse_reward_claims(text)

    if not claims:
        return ParsedReward(None, None, [], [])

    currencies = {claim.currency for claim in claims}
    selected = (
        max(claims, key=lambda item: item.amount)
        if len(currencies) == 1
        else claims[0]
    )
    raw_matches = list(dict.fromkeys(claim.raw for claim in claims))[:8]
    return ParsedReward(selected.amount, selected.currency, raw_matches, claims[:8])


def _claim_matches(parsed: ParsedReward, claimed_reward: str | None) -> bool | None:
    if not claimed_reward:
        return None
    claimed = parse_rewards(claimed_reward)
    if claimed.amount is None or parsed.amount is None:
        return False
    return claimed.currency == parsed.currency and abs(claimed.amount - parsed.amount) < 1e-9


def _linked_pull_requests(
    timeline: list[dict[str, Any]],
) -> tuple[list[str], list[str]]:
    active_urls: list[str] = []
    historical_urls: list[str] = []
    for event in timeline:
        source_issue = (event.get("source") or {}).get("issue") or {}
        if source_issue.get("pull_request") and source_issue.get("html_url"):
            target = (
                historical_urls
                if (source_issue.get("state") or "").lower() == "closed"
                else active_urls
            )
            target.append(source_issue["html_url"])
        if event.get("event") == "connected":
            subject = event.get("subject") or {}
            if subject.get("type") == "PullRequest" and subject.get("url"):
                target = (
                    historical_urls
                    if (subject.get("state") or "").lower() == "closed"
                    else active_urls
                )
                target.append(subject.get("html_url") or subject["url"])
    return (
        list(dict.fromkeys(active_urls)),
        list(dict.fromkeys(historical_urls)),
    )


def _normalized_login(entity: dict[str, Any]) -> str:
    login = ((entity.get("user") or {}).get("login") or "").lower()
    return re.sub(r"\[bot\]$", "", login)


def _is_maintainer(entity: dict[str, Any]) -> bool:
    return (entity.get("author_association") or "").upper() in MAINTAINER_ASSOCIATIONS


def _comment_reward_grade(
    comment: dict[str, Any],
    *,
    issue_author: str,
    has_bounty_label: bool,
) -> str | None:
    author = _normalized_login(comment)
    if author in TRUSTED_PAYMENT_ACTORS:
        return "platform"
    if _is_maintainer(comment):
        return "maintainer"
    if has_bounty_label and author and author == issue_author:
        return "repository_label"
    return None


def _select_reward(
    issue: dict[str, Any],
    comments: list[dict[str, Any]],
    labels: list[str],
) -> RewardSelection:
    issue_url = issue.get("html_url") or ""
    issue_author = _normalized_login(issue)
    has_bounty_label = any(
        re.search(r"\b(?:bounty|reward)\b", label, re.IGNORECASE)
        for label in labels
    )

    issue_parsed = parse_rewards(issue.get("title") or "")
    if issue_parsed.amount is None:
        issue_parsed = parse_rewards(issue.get("body") or "")

    issue_grade: str | None = None
    if has_bounty_label and issue_parsed.amount is not None:
        issue_grade = "repository_label"
    elif _is_maintainer(issue) and issue_parsed.amount is not None:
        issue_grade = "maintainer"

    authoritative_comments: list[tuple[str, str, ParsedReward, str]] = []
    ignored_untrusted_matches: list[str] = []
    for comment in comments:
        body = comment.get("body") or ""
        parsed = parse_rewards(body)
        if parsed.amount is None:
            continue
        grade = _comment_reward_grade(
            comment,
            issue_author=issue_author,
            has_bounty_label=has_bounty_label,
        )
        if grade and REWARD_CHANGE_WORDS.search(body):
            authoritative_comments.append(
                (
                    comment.get("created_at") or "",
                    grade,
                    parsed,
                    comment.get("html_url") or issue_url,
                )
            )
        else:
            ignored_untrusted_matches.extend(parsed.raw_matches)

    if authoritative_comments:
        _, grade, parsed, url = max(authoritative_comments, key=lambda item: item[0])
        return RewardSelection(
            parsed=parsed,
            source_grade=grade,
            source_urls=[url],
            ignored_untrusted_matches=list(dict.fromkeys(ignored_untrusted_matches))[:8],
        )

    if issue_grade:
        return RewardSelection(
            parsed=issue_parsed,
            source_grade=issue_grade,
            source_urls=[issue_url] if issue_url else [],
            ignored_untrusted_matches=list(dict.fromkeys(ignored_untrusted_matches))[:8],
        )

    if issue_parsed.amount is not None:
        return RewardSelection(
            parsed=issue_parsed,
            source_grade="unverified",
            source_urls=[issue_url] if issue_url else [],
            ignored_untrusted_matches=list(dict.fromkeys(ignored_untrusted_matches))[:8],
        )

    return RewardSelection(
        parsed=ParsedReward(None, None, [], []),
        source_grade="none",
        source_urls=[],
        ignored_untrusted_matches=list(dict.fromkeys(ignored_untrusted_matches))[:8],
    )


def _active_hold(
    issue: dict[str, Any],
    comments: list[dict[str, Any]],
) -> tuple[bool, str | None]:
    issue_author = _normalized_login(issue)
    active = bool(HOLD_WORDS.search(issue.get("body") or ""))
    source_url = issue.get("html_url") if active else None

    for comment in sorted(comments, key=lambda item: item.get("created_at") or ""):
        author = _normalized_login(comment)
        if not (_is_maintainer(comment) or (author and author == issue_author)):
            continue
        body = comment.get("body") or ""
        if HOLD_WORDS.search(body):
            active = True
            source_url = comment.get("html_url") or source_url
        if RELEASE_WORDS.search(body):
            active = False
            source_url = None
    return active, source_url


def _worker_intents(comments: list[dict[str, Any]]) -> list[dict[str, Any]]:
    signals: list[dict[str, Any]] = []
    for comment in comments:
        author = _normalized_login(comment)
        if author in TRUSTED_PAYMENT_ACTORS or (comment.get("user") or {}).get("type") == "Bot":
            continue
        if WORKER_INTENT.search(comment.get("body") or ""):
            signals.append(comment)
    return signals


def evaluate_issue(
    issue: dict[str, Any],
    comments: list[dict[str, Any]],
    timeline: list[dict[str, Any]],
    *,
    claimed_reward: str | None = None,
    comments_complete: bool = True,
    timeline_complete: bool = True,
    evidence_errors: list[str] | None = None,
) -> dict[str, Any]:
    body = issue.get("body") or ""
    labels = [
        label.get("name", "") if isinstance(label, dict) else str(label)
        for label in issue.get("labels", [])
    ]
    has_bounty_label = any(
        re.search(r"\b(?:bounty|reward)\b", label, re.IGNORECASE)
        for label in labels
    )
    reward_selection = _select_reward(issue, comments, labels)
    parsed_reward = reward_selection.parsed
    linked_prs, historical_prs = _linked_pull_requests(timeline)
    worker_comments = _worker_intents(comments)
    active_hold, hold_url = _active_hold(issue, comments)
    assignees = issue.get("assignees") or []
    state = (issue.get("state") or "unknown").lower()
    issue_url = issue.get("html_url") or ""

    evidence: list[EvidenceItem] = [
        EvidenceItem(kind="issue", label=f"Issue is {state}", url=issue_url)
    ]
    for url in linked_prs:
        evidence.append(
            kind_evidence(
                "competition",
                "Active or status-unknown linked pull request",
                url,
            )
        )
    for url in historical_prs:
        evidence.append(
            kind_evidence("competition", "Closed linked pull request", url)
        )
    for comment in worker_comments[:5]:
        evidence.append(
            kind_evidence(
                "competition",
                f"Work-intent comment by @{(comment.get('user') or {}).get('login', 'unknown')}",
                comment.get("html_url") or issue_url,
                comment.get("created_at"),
            )
        )
    for url in reward_selection.source_urls:
        evidence.append(
            kind_evidence(
                "payment",
                f"Selected reward source ({reward_selection.source_grade})",
                url,
            )
        )
    if active_hold and hold_url:
        evidence.append(
            kind_evidence("availability", "Unresolved hold or dependency", hold_url)
        )

    reward = RewardEvidence(
        amount=parsed_reward.amount,
        currency=parsed_reward.currency,
        raw_matches=parsed_reward.raw_matches,
        claims=[
            {"amount": claim.amount, "currency": claim.currency, "raw": claim.raw}
            for claim in parsed_reward.claims
        ],
        source_grade=reward_selection.source_grade,
        source_urls=reward_selection.source_urls,
        claimed_reward=claimed_reward,
        claim_matches_issue=_claim_matches(parsed_reward, claimed_reward),
    )

    availability = 35 if state == "open" else 0

    competition = 30
    competition -= min(20, len(assignees) * 20)
    competition -= min(30, len(linked_prs) * 30)
    competition -= min(8, len(historical_prs) * 4)
    competition -= min(18, len(worker_comments) * 9)
    competition -= min(8, max(0, len(comments) - 3) // 3)
    competition = max(0, competition)

    payment_evidence = 0
    if (
        parsed_reward.amount is not None
        and reward_selection.source_grade not in {"unverified", "none"}
    ):
        payment_evidence += 8
    if has_bounty_label:
        payment_evidence += 6
    if PAYMENT_WORDS.search(body) and reward_selection.source_grade in {
        "maintainer",
        "repository_label",
    }:
        payment_evidence += 5
    authoritative_payment_comments = [
        comment
        for comment in comments
        if _comment_reward_grade(
            comment,
            issue_author=_normalized_login(issue),
            has_bounty_label=has_bounty_label,
        )
        and REWARD_CHANGE_WORDS.search(comment.get("body") or "")
    ]
    if authoritative_payment_comments:
        payment_evidence += 6
        first = authoritative_payment_comments[-1]
        evidence.append(
            kind_evidence(
                "payment",
                "Maintainer, sponsor, or platform payment statement",
                first.get("html_url") or issue_url,
                first.get("created_at"),
            )
        )
    payment_evidence = min(25, payment_evidence)

    updated_at = datetime.fromisoformat(issue["updated_at"].replace("Z", "+00:00"))
    age_days = max(0, (datetime.now(UTC) - updated_at).days)
    scope_and_freshness = 0
    if len(body.strip()) >= 120:
        scope_and_freshness += 5
    if SCOPE_WORDS.search(body):
        scope_and_freshness += 3
    if age_days <= 30:
        scope_and_freshness += 2
    elif age_days > 365:
        scope_and_freshness = max(0, scope_and_freshness - 3)
    scope_and_freshness = min(10, scope_and_freshness)

    total = max(0, min(100, availability + competition + payment_evidence + scope_and_freshness))
    reasons: list[str] = []
    warnings: list[str] = []
    evidence_errors = evidence_errors or []

    if state != "open":
        verdict = "NO_GO"
        reasons.append("The issue is not open.")
    elif active_hold:
        verdict = "NO_GO"
        reasons.append(
            "A maintainer or issue sponsor left an unresolved hold or dependency."
        )
    elif linked_prs:
        verdict = "NO_GO"
        reasons.append(
            f"{len(linked_prs)} active or status-unknown linked pull request(s) "
            "indicate implementation competition."
        )
    elif assignees:
        verdict = "NO_GO"
        reasons.append(f"The issue already has {len(assignees)} assignee(s).")
    elif worker_comments:
        verdict = "NO_GO"
        reasons.append("A contributor has publicly indicated that implementation work has started.")
    elif not comments_complete or not timeline_complete:
        verdict = "UNKNOWN"
        reasons.append(
            "GitHub did not return complete comments and timeline evidence, so a safe GO verdict is impossible."
        )
    elif historical_prs:
        verdict = "CONDITIONAL"
        reasons.append(
            "Closed linked pull request(s) require a maintainer to confirm that the task remains open."
        )
    elif payment_evidence < 8:
        verdict = "CONDITIONAL"
        reasons.append("The payment promise is not explicit enough to treat as verified.")
    elif total >= 70:
        verdict = "GO"
        reasons.append("The issue is open, unassigned, and has no linked implementation PR in the public timeline.")
    elif total >= 45:
        verdict = "CONDITIONAL"
        reasons.append("The opportunity is open but one or more evidence dimensions are weak.")
    else:
        verdict = "NO_GO"
        reasons.append("The combined availability, competition, and payment evidence is too weak.")

    if verdict == "NO_GO":
        total = min(total, 35)
    elif verdict in {"CONDITIONAL", "UNKNOWN"}:
        total = min(total, 69 if verdict == "CONDITIONAL" else 40)

    if parsed_reward.amount is None:
        warnings.append(
            "No explicit reward amount was detected in the issue or authoritative comments."
        )
    elif reward_selection.source_grade == "unverified":
        warnings.append(
            "The detected amount is not backed by a bounty label, maintainer, "
            "sponsor, or trusted platform statement."
        )
    if reward_selection.ignored_untrusted_matches:
        warnings.append(
            "Reward-like amounts from untrusted commenters were ignored: "
            + ", ".join(reward_selection.ignored_untrusted_matches)
        )
    if claimed_reward and reward.claim_matches_issue is False:
        warnings.append("The supplied reward claim does not match an explicit amount detected in the issue.")
    if age_days > 180:
        warnings.append(f"The issue has not been updated for {age_days} days.")
    warnings.extend(evidence_errors)

    if verdict == "GO":
        next_action = "Ask the maintainer to confirm the amount, scope, and reservation before writing code."
    elif verdict == "CONDITIONAL":
        next_action = "Resolve the listed evidence gaps in a public maintainer comment before starting."
    elif verdict == "NO_GO":
        next_action = "Do not start implementation; select a lower-competition opportunity."
    else:
        next_action = "Collect more primary-source evidence before deciding."

    return {
        "verdict": verdict,
        "claimability_score": total,
        "reward": reward,
        "competition": CompetitionSignals(
            assignee_count=len(assignees),
            linked_pull_request_count=len(linked_prs),
            historical_pull_request_count=len(historical_prs),
            worker_intent_count=len(worker_comments),
            comment_count=len(comments),
            linked_pull_requests=linked_prs,
            historical_pull_requests=historical_prs,
            worker_intent_urls=[comment.get("html_url") for comment in worker_comments if comment.get("html_url")][:8],
        ),
        "score": ScoreBreakdown(
            availability=availability,
            competition=competition,
            payment_evidence=payment_evidence,
            scope_and_freshness=scope_and_freshness,
            total=total,
        ),
        "reasons": reasons,
        "warnings": warnings,
        "evidence": evidence,
        "next_action": next_action,
    }


def kind_evidence(
    kind: str, label: str, url: str, observed_at: str | None = None
) -> EvidenceItem:
    parsed_time = None
    if observed_at:
        parsed_time = datetime.fromisoformat(observed_at.replace("Z", "+00:00"))
    return EvidenceItem(
        kind=kind,
        label=label,
        url=url,
        observed_at=parsed_time,
    )
