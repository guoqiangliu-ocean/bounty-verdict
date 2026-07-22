from datetime import UTC, datetime

from bountyverdict.scoring import evaluate_issue, parse_rewards


NOW = datetime.now(UTC).isoformat().replace("+00:00", "Z")


def issue_fixture(**overrides):
    issue = {
        "title": "[1 XMR] Implement deterministic wallet export",
        "body": (
            "Bounty payout criteria and requirements: implement the exporter, add tests, "
            "document the wire format, and open a pull request. The reward will be paid "
            "after the pull request is merged and the acceptance criteria are met."
        ),
        "state": "open",
        "html_url": "https://github.com/example/project/issues/42",
        "updated_at": NOW,
        "labels": [{"name": "bounty"}],
        "assignees": [],
    }
    issue.update(overrides)
    return issue


def test_parse_rewards_does_not_compare_nominal_values_across_currencies():
    reward = parse_rewards("Bonus 100 USDC, first prize $2,500, fallback 0.5 XMR")
    assert reward.amount == 100
    assert reward.currency == "USDC"
    assert "$2,500" in reward.raw_matches
    assert [(claim.amount, claim.currency) for claim in reward.claims] == [
        (100, "USDC"),
        (2500, "USD"),
        (0.5, "XMR"),
    ]


def test_parse_rewards_supports_compact_amounts_and_sol():
    reward = parse_rewards("Prize: $10k plus 2 SOL")
    assert reward.amount == 10_000
    assert reward.currency == "USD"


def test_clean_open_bounty_is_go():
    result = evaluate_issue(issue_fixture(), [], [])
    assert result["verdict"] == "GO"
    assert result["claimability_score"] >= 70
    assert result["competition"].linked_pull_request_count == 0


def test_linked_pull_request_is_no_go():
    timeline = [
        {
            "event": "cross-referenced",
            "source": {
                "issue": {
                    "html_url": "https://github.com/example/project/pull/99",
                    "pull_request": {"url": "https://api.github.com/repos/example/project/pulls/99"},
                }
            },
        }
    ]
    result = evaluate_issue(issue_fixture(), [], timeline)
    assert result["verdict"] == "NO_GO"
    assert result["competition"].linked_pull_request_count == 1


def test_public_work_intent_is_no_go():
    comments = [
        {
            "body": "I'm working on this and should have a patch soon.",
            "html_url": "https://github.com/example/project/issues/42#issuecomment-1",
            "created_at": NOW,
            "user": {"login": "another-builder", "type": "User"},
        }
    ]
    result = evaluate_issue(issue_fixture(), comments, [])
    assert result["verdict"] == "NO_GO"
    assert result["competition"].worker_intent_count == 1


def test_maintainer_pull_request_instruction_is_not_work_intent():
    comments = [
        {
            "body": "Please open a pull request when the implementation is ready.",
            "html_url": "https://github.com/example/project/issues/42#issuecomment-2",
            "created_at": NOW,
            "user": {"login": "maintainer", "type": "User"},
            "author_association": "OWNER",
        }
    ]
    result = evaluate_issue(issue_fixture(), comments, [])
    assert result["verdict"] == "GO"
    assert result["competition"].worker_intent_count == 0


def test_would_like_to_work_is_detected():
    comments = [
        {
            "body": "I would like to work on this bounty.",
            "html_url": "https://github.com/example/project/issues/42#issuecomment-3",
            "created_at": NOW,
            "user": {"login": "builder", "type": "User"},
            "author_association": "NONE",
        }
    ]
    result = evaluate_issue(issue_fixture(), comments, [])
    assert result["verdict"] == "NO_GO"
    assert result["competition"].worker_intent_count == 1


def test_assigned_issue_is_no_go():
    result = evaluate_issue(issue_fixture(assignees=[{"login": "builder"}]), [], [])
    assert result["verdict"] == "NO_GO"


def test_claim_mismatch_is_exposed():
    result = evaluate_issue(issue_fixture(), [], [], claimed_reward="2.5 XMR")
    assert result["reward"].claim_matches_issue is False
    assert any("does not match" in warning for warning in result["warnings"])


def test_untrusted_comment_amount_does_not_override_labeled_reward():
    comments = [
        {
            "body": "The reward is definitely 1000 USDC.",
            "html_url": "https://github.com/example/project/issues/42#issuecomment-4",
            "created_at": NOW,
            "user": {"login": "applicant", "type": "User"},
            "author_association": "NONE",
        }
    ]
    result = evaluate_issue(issue_fixture(), comments, [])
    assert result["reward"].amount == 1
    assert result["reward"].currency == "XMR"
    assert result["reward"].source_grade == "repository_label"
    assert any("1000 USDC" in warning for warning in result["warnings"])


def test_maintainer_comment_can_update_reward():
    comments = [
        {
            "body": "Bumping the bounty to 2 XMR.",
            "html_url": "https://github.com/example/project/issues/42#issuecomment-5",
            "created_at": NOW,
            "user": {"login": "maintainer", "type": "User"},
            "author_association": "OWNER",
        }
    ]
    result = evaluate_issue(issue_fixture(), comments, [])
    assert result["reward"].amount == 2
    assert result["reward"].source_grade == "maintainer"


def test_closed_linked_pr_is_conditional_not_hard_competition():
    timeline = [
        {
            "event": "cross-referenced",
            "source": {
                "issue": {
                    "html_url": "https://github.com/example/project/pull/98",
                    "state": "closed",
                    "pull_request": {
                        "url": "https://api.github.com/repos/example/project/pulls/98"
                    },
                }
            },
        }
    ]
    result = evaluate_issue(issue_fixture(), [], timeline)
    assert result["verdict"] == "CONDITIONAL"
    assert result["competition"].linked_pull_request_count == 0
    assert result["competition"].historical_pull_request_count == 1


def test_unresolved_hold_is_no_go_and_later_release_clears_it():
    issue = issue_fixture(
        body=(
            "Switch dependencies once the upstream library is mature enough. "
            "The bounty requirements are documented here."
        ),
        user={"login": "sponsor"},
    )
    held = evaluate_issue(issue, [], [])
    assert held["verdict"] == "NO_GO"

    comments = [
        {
            "body": "I am attaching a bounty now. Claimable by anyone who implements it.",
            "html_url": "https://github.com/example/project/issues/42#issuecomment-6",
            "created_at": NOW,
            "user": {"login": "sponsor", "type": "User"},
            "author_association": "NONE",
        }
    ]
    released = evaluate_issue(issue, comments, [])
    assert released["verdict"] == "GO"


def test_incomplete_competition_evidence_never_returns_go():
    result = evaluate_issue(
        issue_fixture(),
        [],
        [],
        timeline_complete=False,
        evidence_errors=["Timeline request was rate limited."],
    )
    assert result["verdict"] == "UNKNOWN"
    assert result["claimability_score"] <= 40


def test_unlabeled_unverified_amount_is_conditional():
    issue = issue_fixture(labels=[], author_association="NONE")
    result = evaluate_issue(issue, [], [])
    assert result["verdict"] == "CONDITIONAL"
    assert result["reward"].source_grade == "unverified"
