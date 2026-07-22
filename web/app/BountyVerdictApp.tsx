"use client";

import {
  type CSSProperties,
  type FormEvent,
  useRef,
  useState,
} from "react";

type Verdict = "GO" | "CONDITIONAL" | "UNKNOWN" | "NO_GO";
type SourceGrade = "maintainer" | "repository_label" | "none";

type GitHubUser = {
  login: string;
  html_url?: string;
  type?: string;
};

type GitHubLabel = string | { name?: string };

type GitHubIssue = {
  number: number;
  title: string;
  body: string | null;
  state: "open" | "closed";
  html_url: string;
  url: string;
  comments_url: string;
  author_association?: string;
  user: GitHubUser;
  labels: GitHubLabel[];
  assignees?: GitHubUser[];
  pull_request?: unknown;
  repository_url: string;
};

type GitHubComment = {
  id: number;
  body: string;
  html_url: string;
  created_at: string;
  author_association?: string;
  user: GitHubUser | null;
};

type TimelineIssue = {
  html_url?: string;
  state?: "open" | "closed";
  pull_request?: { html_url?: string };
};

type TimelineEvent = {
  id?: number;
  event?: string;
  created_at?: string;
  source?: { issue?: TimelineIssue };
};

type RateLimit = {
  limit: number | null;
  remaining: number | null;
  resetAt: string | null;
  resource: string | null;
};

type PageResult<T> = {
  items: T[];
  complete: boolean;
  error: string | null;
};

type ParsedAmount = {
  value: number;
  currency: string;
  display: string;
};

type RewardSelection = {
  amount: ParsedAmount | null;
  grade: SourceGrade;
  label: string;
  url: string | null;
  untrustedAmountObserved: boolean;
  cancelled: boolean;
};

type LinkedPullRequest = {
  url: string;
  state: "open" | "closed";
};

type IntentSignal = {
  author: string;
  url: string;
  excerpt: string;
};

type EvidenceLink = {
  label: string;
  url: string;
  kind: "source" | "active" | "historical" | "intent";
};

type AnalysisResult = {
  repository: string;
  issueNumber: number;
  issueTitle: string;
  issueUrl: string;
  issueState: "open" | "closed";
  verdict: Verdict;
  score: number;
  reward: RewardSelection;
  activePullRequests: LinkedPullRequest[];
  historicalPullRequests: LinkedPullRequest[];
  intents: IntentSignal[];
  assigneeCount: number;
  holdActive: boolean;
  reasons: string[];
  warnings: string[];
  evidence: EvidenceLink[];
  observedAt: string;
  rateLimit: RateLimit;
  commentsComplete: boolean;
  timelineComplete: boolean;
};

const TRUSTED_ASSOCIATIONS = new Set(["OWNER", "MEMBER", "COLLABORATOR"]);
const REWARD_CONTEXT =
  /\b(bounty|reward|prize|award|payout|payment|paid|compensation|worth|amount|increase(?:d)?|raised|now)\b|奖励|赏金|报酬|奖金|支付/i;
const REWARD_CANCEL =
  /\b(no\s+(?:longer\s+)?(?:bounty|reward)|bounty\s+(?:is\s+)?(?:removed|cancelled|canceled|withdrawn)|reward\s+(?:is\s+)?(?:removed|cancelled|canceled|withdrawn)|not\s+funded)\b|取消(?:奖励|赏金)|赏金已撤销/i;
const BOUNTY_LABEL = /bounty|reward|prize|paid|赏金|奖励/i;
const HOLD_WORDS =
  /\b(on\s+hold|not\s+available|do\s+not\s+work|don['’]?t\s+work|claimed|reserved|paused|not\s+claimable|no\s+longer\s+accepting)\b|暂停|已认领|不要开始|不可认领|停止接单/i;
const RELEASE_WORDS =
  /\b(available|claimable|open\s+for\s+(?:work|contribution)|bounty\s+is\s+live|attaching\s+(?:the\s+)?bounty|you\s+can\s+work|ready\s+to\s+claim)\b|可以认领|重新开放|赏金已开放/i;
const WORKER_INTENT =
  /\b(i\s*(?:am|'m)\s+(?:working|taking)|i\s+will\s+work|i['’]?ll\s+work|i\s+would\s+like\s+to\s+work|i['’]?d\s+like\s+to\s+work|can\s+i\s+work|may\s+i\s+work|i\s+(?:want\s+to\s+|will\s+)?claim|claiming\s+this|taking\s+this|i\s+(?:have\s+)?opened\s+(?:a\s+)?pr|my\s+pr)\b|我来做|我正在做|我想接|我认领|我已经提交/i;

const CURRENCIES = [
  "USDT",
  "USDC",
  "USDG",
  "DAI",
  "XMR",
  "BTC",
  "ETH",
  "SOL",
  "ERG",
  "ZEN",
  "DASH",
  "CFX",
  "ALGO",
  "XLM",
  "DOT",
  "ADA",
  "AVAX",
  "USD",
];
const CURRENCY_PATTERN = CURRENCIES.join("|");
const MAX_PAGES = 5;

function normalizeAssociation(value?: string) {
  return (value ?? "").toUpperCase();
}

function isTrusted(value?: string) {
  return TRUSTED_ASSOCIATIONS.has(normalizeAssociation(value));
}

function normalizeCurrency(value: string) {
  return value === "$" ? "USD" : value.toUpperCase();
}

function amountValue(raw: string, suffix?: string) {
  const base = Number(raw.replaceAll(",", ""));
  if (!Number.isFinite(base)) return null;
  const multiplier =
    suffix?.toLowerCase() === "k"
      ? 1_000
      : suffix?.toLowerCase() === "m"
        ? 1_000_000
        : 1;
  return base * multiplier;
}

function formatNumber(value: number) {
  return new Intl.NumberFormat("en-US", {
    maximumFractionDigits: value < 10 ? 4 : 2,
  }).format(value);
}

function parseAmounts(text: string): ParsedAmount[] {
  const found: Array<ParsedAmount & { index: number }> = [];
  const patterns = [
    new RegExp(
      `(?:^|[^A-Z0-9_])(?<currency>\\$|${CURRENCY_PATTERN})\\s*[:=]?\\s*(?<value>\\d[\\d,]*(?:\\.\\d+)?)\\s*(?<suffix>[kKmM])?`,
      "gi",
    ),
    new RegExp(
      `(?:^|[^A-Z0-9_])(?<value>\\d[\\d,]*(?:\\.\\d+)?)\\s*(?<suffix>[kKmM])?\\s*(?<currency>${CURRENCY_PATTERN})\\b`,
      "gi",
    ),
  ];

  for (const pattern of patterns) {
    for (const match of text.matchAll(pattern)) {
      const rawValue = match.groups?.value;
      const rawCurrency = match.groups?.currency;
      if (!rawValue || !rawCurrency) continue;
      const value = amountValue(rawValue, match.groups?.suffix);
      if (value === null || value <= 0) continue;
      const currency = normalizeCurrency(rawCurrency);
      found.push({
        value,
        currency,
        display: `${formatNumber(value)} ${currency}`,
        index: match.index ?? 0,
      });
    }
  }

  const deduped = new Map<string, ParsedAmount & { index: number }>();
  for (const amount of found) {
    const key = `${amount.index}:${amount.value}:${amount.currency}`;
    deduped.set(key, amount);
  }
  return [...deduped.values()]
    .sort((a, b) => a.index - b.index)
    .map((amount) => ({
      value: amount.value,
      currency: amount.currency,
      display: amount.display,
    }));
}

function labelNames(issue: GitHubIssue) {
  return issue.labels
    .map((label) => (typeof label === "string" ? label : label.name ?? ""))
    .filter(Boolean);
}

function selectReward(
  issue: GitHubIssue,
  comments: GitHubComment[],
): RewardSelection {
  const issueText = `${issue.title}\n${issue.body ?? ""}`;
  const issueAmounts = parseAmounts(issueText);
  const hasBountyLabel = labelNames(issue).some((label) =>
    BOUNTY_LABEL.test(label),
  );
  const trustedIssue = isTrusted(issue.author_association);
  let untrustedAmountObserved =
    issueAmounts.length > 0 && !trustedIssue && !hasBountyLabel;
  let cancelled = false;
  let selected: RewardSelection = {
    amount: null,
    grade: "none",
    label: "No trusted reward amount found",
    url: null,
    untrustedAmountObserved,
    cancelled,
  };

  if (issueAmounts.length > 0 && (trustedIssue || hasBountyLabel)) {
    const grade: SourceGrade = trustedIssue
      ? "maintainer"
      : "repository_label";
    selected = {
      amount: issueAmounts.at(-1) ?? null,
      grade,
      label:
        grade === "maintainer"
          ? "Issue text by trusted repository member"
          : "Issue text backed by repository bounty label",
      url: issue.html_url,
      untrustedAmountObserved,
      cancelled,
    };
  }

  const orderedComments = [...comments].sort((a, b) =>
    a.created_at.localeCompare(b.created_at),
  );
  for (const comment of orderedComments) {
    const amounts = parseAmounts(comment.body);
    if (!isTrusted(comment.author_association)) {
      if (amounts.length > 0) untrustedAmountObserved = true;
      continue;
    }
    if (REWARD_CANCEL.test(comment.body)) {
      cancelled = true;
      selected = {
        amount: null,
        grade: "maintainer",
        label: "Trusted repository member cancelled or removed the reward",
        url: comment.html_url,
        untrustedAmountObserved,
        cancelled,
      };
      continue;
    }
    if (amounts.length > 0 && REWARD_CONTEXT.test(comment.body)) {
      cancelled = false;
      selected = {
        amount: amounts.at(-1) ?? null,
        grade: "maintainer",
        label: "Latest reward statement by trusted repository member",
        url: comment.html_url,
        untrustedAmountObserved,
        cancelled,
      };
    }
  }
  return { ...selected, untrustedAmountObserved, cancelled };
}

function pullRequestsFromTimeline(events: TimelineEvent[]) {
  const byUrl = new Map<string, LinkedPullRequest>();
  for (const event of events) {
    if (event.event !== "cross-referenced") continue;
    const source = event.source?.issue;
    if (!source?.pull_request) continue;
    const url = source.html_url ?? source.pull_request.html_url;
    if (!url) continue;
    byUrl.set(url, {
      url,
      state: source.state === "open" ? "open" : "closed",
    });
  }
  return [...byUrl.values()];
}

function intentSignals(comments: GitHubComment[]): IntentSignal[] {
  return comments
    .filter((comment) => {
      const login = comment.user?.login ?? "";
      const isBot =
        comment.user?.type === "Bot" || login.toLowerCase().endsWith("[bot]");
      return !isBot && WORKER_INTENT.test(comment.body);
    })
    .map((comment) => ({
      author: comment.user?.login ?? "unknown",
      url: comment.html_url,
      excerpt:
        comment.body.replace(/\s+/g, " ").trim().slice(0, 120) ||
        "Intent comment",
    }));
}

function activeHold(issue: GitHubIssue, comments: GitHubComment[]) {
  const issueAuthoritative =
    isTrusted(issue.author_association) ||
    labelNames(issue).some((label) => BOUNTY_LABEL.test(label));
  let hold =
    issueAuthoritative &&
    HOLD_WORDS.test(`${issue.title}\n${issue.body ?? ""}`);
  const ordered = [...comments].sort((a, b) =>
    a.created_at.localeCompare(b.created_at),
  );
  for (const comment of ordered) {
    if (!isTrusted(comment.author_association)) continue;
    if (HOLD_WORDS.test(comment.body)) hold = true;
    if (RELEASE_WORDS.test(comment.body)) hold = false;
  }
  return hold;
}

function rateFromResponse(response: Response): RateLimit {
  const limitHeader = response.headers.get("x-ratelimit-limit");
  const remainingHeader = response.headers.get("x-ratelimit-remaining");
  const resetHeader = response.headers.get("x-ratelimit-reset");
  const resetSeconds = resetHeader === null ? null : Number(resetHeader);
  return {
    limit: limitHeader === null ? null : Number(limitHeader),
    remaining: remainingHeader === null ? null : Number(remainingHeader),
    resetAt: resetSeconds !== null && Number.isFinite(resetSeconds) && resetSeconds > 0
      ? new Date(resetSeconds * 1_000).toISOString()
      : null,
    resource: response.headers.get("x-ratelimit-resource"),
  };
}

function combineRates(rates: RateLimit[]): RateLimit {
  if (rates.length === 0) {
    return { limit: null, remaining: null, resetAt: null, resource: null };
  }
  return rates.reduce((lowest, current) => {
    if (lowest.remaining === null) return current;
    if (current.remaining === null) return lowest;
    return current.remaining < lowest.remaining ? current : lowest;
  });
}

function nextLink(linkHeader: string | null) {
  if (!linkHeader) return null;
  for (const part of linkHeader.split(",")) {
    const match = part.match(/<([^>]+)>;\s*rel="([^"]+)"/);
    if (match?.[2] === "next") return match[1];
  }
  return null;
}

async function fetchJson<T>(
  url: string,
  signal: AbortSignal,
  rates: RateLimit[],
) {
  const response = await fetch(url, {
    headers: {
      Accept: "application/vnd.github+json",
      "X-GitHub-Api-Version": "2022-11-28",
    },
    signal,
  });
  rates.push(rateFromResponse(response));
  if (!response.ok) {
    const message =
      response.status === 403
        ? "GitHub refused the request or the public API rate limit was exhausted."
        : response.status === 404
          ? "The public issue was not found. Private repositories are not accessible."
          : `GitHub API returned HTTP ${response.status}.`;
    throw new Error(message);
  }
  return {
    data: (await response.json()) as T,
    response,
  };
}

async function fetchPages<T>(
  firstUrl: string,
  signal: AbortSignal,
  rates: RateLimit[],
): Promise<PageResult<T>> {
  const items: T[] = [];
  let url: string | null = firstUrl;
  for (let page = 1; page <= MAX_PAGES && url; page += 1) {
    try {
      const { data, response } = await fetchJson<T[]>(url, signal, rates);
      if (!Array.isArray(data)) {
        return {
          items,
          complete: false,
          error: "GitHub returned an unexpected collection response.",
        };
      }
      items.push(...data);
      url = nextLink(response.headers.get("link"));
      if (!url) return { items, complete: true, error: null };
    } catch (error) {
      if (signal.aborted) throw error;
      return {
        items,
        complete: false,
        error: error instanceof Error ? error.message : "Unknown GitHub error",
      };
    }
  }
  return {
    items,
    complete: url === null,
    error:
      url === null
        ? null
        : `More than ${MAX_PAGES * 100} records exist; evidence is incomplete.`,
  };
}

function parseIssueUrl(input: string) {
  const normalized = /^https?:\/\//i.test(input.trim())
    ? input.trim()
    : `https://${input.trim()}`;
  const match = normalized.match(
    /^https?:\/\/(?:www\.)?github\.com\/([^/]+)\/([^/]+)\/issues\/(\d+)(?:[/?#].*)?$/i,
  );
  if (!match) {
    throw new Error(
      "请输入公开 GitHub Issue 链接，例如 github.com/owner/repo/issues/123。",
    );
  }
  return {
    owner: match[1],
    repo: match[2],
    number: Number(match[3]),
  };
}

function analyze(
  issue: GitHubIssue,
  commentsPage: PageResult<GitHubComment>,
  timelinePage: PageResult<TimelineEvent>,
  repository: string,
  rates: RateLimit[],
): AnalysisResult {
  const reward = selectReward(issue, commentsPage.items);
  const pullRequests = pullRequestsFromTimeline(timelinePage.items);
  const activePullRequests = pullRequests.filter((pr) => pr.state === "open");
  const historicalPullRequests = pullRequests.filter(
    (pr) => pr.state === "closed",
  );
  const intents = intentSignals(commentsPage.items);
  const assigneeCount = issue.assignees?.length ?? 0;
  const holdActive = activeHold(issue, commentsPage.items);
  const evidenceComplete = commentsPage.complete && timelinePage.complete;
  const reasons: string[] = [];
  const warnings: string[] = [];
  let score = 100;

  if (issue.state === "closed") {
    reasons.push("Issue 已关闭 / issue is closed.");
    score -= 100;
  }
  if (activePullRequests.length > 0) {
    reasons.push(
      `发现 ${activePullRequests.length} 个活跃关联 PR / active linked PRs found.`,
    );
    score -= 70;
  }
  if (assigneeCount > 0) {
    reasons.push(`已有 ${assigneeCount} 位受让人 / issue already has assignees.`);
    score -= 60;
  }
  if (holdActive) {
    reasons.push("维护者的最新状态为暂停或已认领 / maintainer hold is active.");
    score -= 70;
  }
  if (intents.length > 0) {
    reasons.push(
      `发现 ${intents.length} 条第一人称接单意向 / first-person worker intents found.`,
    );
    score -= Math.min(45, 18 + intents.length * 7);
  }
  if (!reward.amount) {
    reasons.push("没有可信的明确奖励金额 / no trusted explicit reward amount.");
    score -= 35;
  } else {
    reasons.push(`可信奖励证据：${reward.amount.display} / trusted reward evidence.`);
  }
  if (historicalPullRequests.length > 0) {
    reasons.push(
      `有 ${historicalPullRequests.length} 个已关闭的历史 PR；不作为活跃抢单，但需人工复核。`,
    );
    score -= Math.min(24, 8 + historicalPullRequests.length * 4);
  }
  if (!evidenceComplete) {
    reasons.push("评论或时间线证据不完整，系统关闭 GO / evidence incomplete; GO disabled.");
    score = Math.min(score, 40);
  }

  if (!commentsPage.complete) {
    warnings.push(
      `Comments incomplete: ${commentsPage.error ?? "pagination limit reached"}`,
    );
  }
  if (!timelinePage.complete) {
    warnings.push(
      `Timeline incomplete: ${timelinePage.error ?? "pagination limit reached"}`,
    );
  }
  if (reward.untrustedAmountObserved) {
    warnings.push(
      "Untrusted commenter/author amounts were observed and deliberately ignored.",
    );
  }
  if (reward.cancelled) {
    warnings.push("The latest trusted reward statement cancels or removes the reward.");
  }
  const rateLimit = combineRates(rates);
  if (rateLimit.remaining !== null && rateLimit.remaining <= 5) {
    warnings.push("GitHub public API rate limit is nearly exhausted.");
  }

  const hardBlocker =
    issue.state === "closed" ||
    activePullRequests.length > 0 ||
    assigneeCount > 0 ||
    holdActive;
  let verdict: Verdict;
  if (hardBlocker) {
    verdict = "NO_GO";
    score = Math.min(score, 25);
  } else if (!evidenceComplete || !reward.amount) {
    verdict = "UNKNOWN";
    score = Math.min(score, 49);
  } else if (
    historicalPullRequests.length > 0 ||
    intents.length > 0 ||
    reward.grade !== "maintainer"
  ) {
    verdict = "CONDITIONAL";
    score = Math.min(score, 74);
  } else {
    verdict = "GO";
    score = Math.max(score, 80);
  }
  score = Math.max(0, Math.min(100, Math.round(score)));

  const evidence: EvidenceLink[] = [
    {
      label: `Issue #${issue.number}`,
      url: issue.html_url,
      kind: "source",
    },
  ];
  if (reward.url && reward.url !== issue.html_url) {
    evidence.push({
      label: "Reward source",
      url: reward.url,
      kind: "source",
    });
  }
  activePullRequests.forEach((pr, index) =>
    evidence.push({
      label: `Active PR ${index + 1}`,
      url: pr.url,
      kind: "active",
    }),
  );
  historicalPullRequests.forEach((pr, index) =>
    evidence.push({
      label: `Historical PR ${index + 1}`,
      url: pr.url,
      kind: "historical",
    }),
  );
  intents.forEach((intent) =>
    evidence.push({
      label: `Intent: @${intent.author}`,
      url: intent.url,
      kind: "intent",
    }),
  );

  return {
    repository,
    issueNumber: issue.number,
    issueTitle: issue.title,
    issueUrl: issue.html_url,
    issueState: issue.state,
    verdict,
    score,
    reward,
    activePullRequests,
    historicalPullRequests,
    intents,
    assigneeCount,
    holdActive,
    reasons,
    warnings,
    evidence,
    observedAt: new Date().toISOString(),
    rateLimit,
    commentsComplete: commentsPage.complete,
    timelineComplete: timelinePage.complete,
  };
}

const VERDICT_COPY: Record<
  Verdict,
  { label: string; subtitle: string; action: string }
> = {
  GO: {
    label: "GO",
    subtitle: "证据支持现在进入人工认领",
    action: "Verify the bounty terms, then ask the maintainer before coding.",
  },
  CONDITIONAL: {
    label: "CONDITIONAL",
    subtitle: "存在历史竞争或证据等级限制",
    action: "Read the linked evidence and get a maintainer confirmation first.",
  },
  UNKNOWN: {
    label: "UNKNOWN",
    subtitle: "证据不足，不能安全判断",
    action: "Do not start work until the missing evidence is confirmed.",
  },
  NO_GO: {
    label: "NO GO",
    subtitle: "已有明确阻断信号",
    action: "Skip this issue unless the maintainer explicitly reopens it.",
  },
};

function Metric({
  eyebrow,
  value,
  note,
  tone = "neutral",
}: {
  eyebrow: string;
  value: string;
  note: string;
  tone?: "neutral" | "good" | "warn" | "bad";
}) {
  return (
    <article className={"metric metric--" + tone}>
      <p className="metric__eyebrow">{eyebrow}</p>
      <p className="metric__value">{value}</p>
      <p className="metric__note">{note}</p>
    </article>
  );
}

function rateLabel(rateLimit: RateLimit) {
  if (rateLimit.remaining === null || rateLimit.limit === null) {
    return "Not reported";
  }
  return rateLimit.remaining + " / " + rateLimit.limit;
}

function localDate(iso: string | null) {
  if (!iso) return "Not reported";
  return new Intl.DateTimeFormat(undefined, {
    dateStyle: "medium",
    timeStyle: "short",
  }).format(new Date(iso));
}

async function requestPublicVetApi(
  issueUrl: string,
  signal: AbortSignal,
): Promise<AnalysisResult | null> {
  let response: Response;
  try {
    response = await fetch("/v1/vet", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ issue_url: issueUrl }),
      signal,
    });
  } catch {
    return null;
  }
  let payload: {
    ok?: boolean;
    result?: AnalysisResult;
    error?: { message?: string };
  };
  try {
    payload = (await response.json()) as typeof payload;
  } catch {
    return null;
  }
  if (!response.ok || payload.ok === false) {
    throw new Error(
      payload.error?.message ??
        "BountyVerdict API could not complete the evidence check.",
    );
  }
  return payload.result ?? null;
}

export default function BountyVerdictApp() {
  const [issueUrl, setIssueUrl] = useState("");
  const [result, setResult] = useState<AnalysisResult | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const controllerRef = useRef<AbortController | null>(null);

  async function runAnalysis(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    controllerRef.current?.abort();
    const controller = new AbortController();
    controllerRef.current = controller;
    setLoading(true);
    setError(null);
    setResult(null);

    try {
      const apiResult = await requestPublicVetApi(
        issueUrl,
        controller.signal,
      );
      if (apiResult) {
        if (!controller.signal.aborted) setResult(apiResult);
        return;
      }

      // A network-level API failure falls back to the same fail-closed
      // public GitHub analysis in the browser. API verdict errors do not.
      const target = parseIssueUrl(issueUrl);
      const rates: RateLimit[] = [];
      const apiRoot =
        "https://api.github.com/repos/" +
        encodeURIComponent(target.owner) +
        "/" +
        encodeURIComponent(target.repo) +
        "/issues/" +
        target.number;
      const { data: issue } = await fetchJson<GitHubIssue>(
        apiRoot,
        controller.signal,
        rates,
      );
      if (issue.pull_request) {
        throw new Error(
          "该链接是 Pull Request，不是 Issue。请粘贴 /issues/ 链接。",
        );
      }
      const [commentsPage, timelinePage] = await Promise.all([
        fetchPages<GitHubComment>(
          apiRoot + "/comments?per_page=100",
          controller.signal,
          rates,
        ),
        fetchPages<TimelineEvent>(
          apiRoot + "/timeline?per_page=100",
          controller.signal,
          rates,
        ),
      ]);
      if (controller.signal.aborted) return;
      setResult(
        analyze(
          issue,
          commentsPage,
          timelinePage,
          target.owner + "/" + target.repo,
          rates,
        ),
      );
    } catch (caught) {
      if (controller.signal.aborted) return;
      setError(
        caught instanceof Error
          ? caught.message
          : "分析失败 / analysis failed.",
      );
    } finally {
      if (!controller.signal.aborted) setLoading(false);
    }
  }

  return (
    <div className="site-shell">
      <a className="skip-link" href="#analyzer">
        Skip to analyzer
      </a>

      <header className="topbar">
        <a className="brand" href="#top" aria-label="BountyVerdict home">
          <span className="brand__mark" aria-hidden="true">
            BV
          </span>
          <span>BountyVerdict</span>
          <span className="brand__beta">BETA</span>
        </a>
        <nav className="nav" aria-label="Primary navigation">
          <a href="#how-it-works">Method</a>
          <a href="#privacy">Privacy</a>
          <span className="network-pill">
            <span className="network-pill__dot" aria-hidden="true" />
            PUBLIC API
          </span>
        </nav>
      </header>

      <main id="top">
        <section className="hero" aria-labelledby="hero-title">
          <div className="hero__signal" aria-hidden="true">
            <span>01</span>
            <span className="hero__signal-line" />
            <span>EVIDENCE FIRST</span>
          </div>
          <div className="hero__copy">
            <p className="kicker">WEB3 BOUNTY TRIAGE / 公开悬赏预检</p>
            <h1 id="hero-title">
              Check the evidence
              <span>before you write the code.</span>
            </h1>
            <p className="hero__lede">
              Paste a public GitHub issue. BountyVerdict checks trusted reward
              statements, active competition, worker intent and missing
              evidence—from GitHub&apos;s public API.
            </p>
            <p className="hero__lede hero__lede--cn">
              在投入时间之前，先确认奖励金额是否可信、是否已有活跃 PR、是否有人认领，以及证据是否完整。
            </p>
          </div>

          <div className="trust-rail" aria-label="Product guarantees">
            <span>NO SIGN-IN</span>
            <span>NO WALLET</span>
            <span>NO PAYMENT</span>
            <span>PUBLIC DATA ONLY</span>
          </div>
        </section>

        <section
          className="analyzer"
          id="analyzer"
          aria-labelledby="analyzer-title"
        >
          <div className="analyzer__heading">
            <div>
              <p className="section-index">01 / ANALYZE</p>
              <h2 id="analyzer-title">Run an evidence check</h2>
            </div>
            <p>
              Public issue URL only
              <br />
              仅支持公开仓库
            </p>
          </div>

          <form className="issue-form" onSubmit={runAnalysis}>
            <label htmlFor="issue-url">
              GitHub issue URL
              <span>公开 Issue 链接</span>
            </label>
            <div className="issue-form__controls">
              <div className="url-field">
                <span aria-hidden="true">GH</span>
                <input
                  id="issue-url"
                  name="issue-url"
                  type="url"
                  inputMode="url"
                  autoCapitalize="none"
                  autoCorrect="off"
                  spellCheck={false}
                  placeholder="https://github.com/owner/repo/issues/123"
                  value={issueUrl}
                  onChange={(event) => setIssueUrl(event.target.value)}
                  disabled={loading}
                  required
                  aria-describedby="url-help"
                />
              </div>
              <button type="submit" disabled={loading}>
                {loading ? (
                  <>
                    <span className="spinner" aria-hidden="true" />
                    ANALYZING
                  </>
                ) : (
                  <>
                    CHECK ISSUE
                    <span aria-hidden="true">↗</span>
                  </>
                )}
              </button>
            </div>
            <div className="issue-form__meta" id="url-help">
              <span>
                <span className="status-dot status-dot--green" aria-hidden="true" />
                Browser → /v1/vet → GitHub REST API
              </span>
              <span>No wallet, account or payment data</span>
            </div>
          </form>

          <div className="result-region" aria-live="polite" aria-busy={loading}>
            {loading && (
              <div className="loading-panel" role="status">
                <div className="loading-panel__scan" aria-hidden="true" />
                <div>
                  <p>Reading public evidence…</p>
                  <span>
                    Issue → comments → timeline / 正在读取公开证据
                  </span>
                </div>
              </div>
            )}

            {error && (
              <div className="error-panel" role="alert">
                <span className="error-panel__mark" aria-hidden="true">
                  !
                </span>
                <div>
                  <p>Unable to complete the check</p>
                  <span>{error}</span>
                </div>
              </div>
            )}

            {!loading && !error && !result && (
              <div className="empty-panel">
                <div className="empty-panel__grid" aria-hidden="true">
                  <span />
                  <span />
                  <span />
                  <span />
                </div>
                <div>
                  <p>Awaiting a public issue</p>
                  <span>
                    No sample verdict is fabricated. Results appear only after a
                    live GitHub check.
                  </span>
                </div>
              </div>
            )}

            {result && <ResultPanel result={result} />}
          </div>
        </section>

        <section className="method" id="how-it-works">
          <div className="section-heading">
            <p className="section-index">02 / METHOD</p>
            <h2>Evidence has a hierarchy.</h2>
            <p>
              A large number in a random comment is not a bounty. The verdict
              follows repository authority and fails closed when critical
              evidence is missing.
            </p>
          </div>
          <div className="method-grid">
            <article>
              <span className="method-number">01</span>
              <p className="method-label">FETCH</p>
              <h3>Public GitHub data</h3>
              <p>
                The public endpoint reads the issue, paginated comments and
                cross-reference timeline from GitHub&apos;s REST API.
              </p>
            </article>
            <article>
              <span className="method-number">02</span>
              <p className="method-label">VERIFY</p>
              <h3>Trusted sources first</h3>
              <p>
                Reward updates count only from OWNER, MEMBER or COLLABORATOR.
                Repository bounty labels can support the original issue amount.
              </p>
            </article>
            <article>
              <span className="method-number">03</span>
              <p className="method-label">DECIDE</p>
              <h3>Fail-closed verdict</h3>
              <p>
                Active PRs, assignees and holds block work. Closed PRs remain
                historical. Missing comments or timeline disables GO.
              </p>
            </article>
          </div>
          <div className="api-contract" aria-label="Public API contract">
            <div>
              <p>AGENT INTERFACE / A2MCP READY</p>
              <span>
                Machine-readable verdicts use the same fail-closed evidence
                rules as this interface.
              </span>
            </div>
            <code>POST /v1/vet</code>
            <code>{'{ "issue_url": "https://github.com/…" }'}</code>
            <code>GET /health</code>
          </div>
        </section>

        <section className="privacy" id="privacy">
          <div>
            <p className="section-index">03 / PRIVACY</p>
            <h2>Your wallet stays out of it.</h2>
          </div>
          <div className="privacy__copy">
            <p>
              BountyVerdict does not request a wallet, seed phrase, API key,
              payment, GitHub login or personal identity. Analysis runs in your
              browser through a stateless JSON endpoint that reads only public
              GitHub data. No application database is configured.
            </p>
            <p>
              本工具不连接钱包、不索要助记词、不收款、不登录 GitHub。请求会经过公开 JSON
              接口读取 GitHub 数据，托管平台和 GitHub 可能保留常规访问日志。最终奖励仍须由项目方确认。
            </p>
          </div>
          <div className="privacy__stamp" aria-label="Read only">
            <span>READ</span>
            <strong>ONLY</strong>
          </div>
        </section>
      </main>

      <footer>
        <div>
          <span className="brand__mark" aria-hidden="true">
            BV
          </span>
          <span>BountyVerdict</span>
        </div>
        <p>
          Decision support, not a payout guarantee. Verify terms with the
          maintainer before starting work.
        </p>
        <a href="#top">BACK TO TOP ↑</a>
      </footer>
    </div>
  );
}

function ResultPanel({ result }: { result: AnalysisResult }) {
  const verdictCopy = VERDICT_COPY[result.verdict];
  const scoreStyle = {
    background:
      "conic-gradient(var(--verdict-accent) " +
      result.score * 3.6 +
      "deg, rgba(255,255,255,.09) 0deg)",
  } as CSSProperties;
  const sourceLabel =
    result.reward.grade === "maintainer"
      ? "Maintainer"
      : result.reward.grade === "repository_label"
        ? "Bounty label"
        : "Unconfirmed";

  return (
    <article className={"verdict verdict--" + result.verdict.toLowerCase()}>
      <div className="verdict__topline">
        <div>
          <p className="verdict__repo">
            {result.repository} <span>/ ISSUE #{result.issueNumber}</span>
          </p>
          <a
            className="verdict__title"
            href={result.issueUrl}
            target="_blank"
            rel="noreferrer"
          >
            {result.issueTitle}
            <span aria-hidden="true">↗</span>
          </a>
        </div>
        <span className={"state state--" + result.issueState}>
          {result.issueState.toUpperCase()}
        </span>
      </div>

      <div className="verdict__hero">
        <div className="verdict__label">
          <p>VERDICT / 判定</p>
          <strong>{verdictCopy.label}</strong>
          <span>{verdictCopy.subtitle}</span>
        </div>
        <div
          className="score-ring"
          style={scoreStyle}
          aria-label={"Evidence score " + result.score + " out of 100"}
        >
          <div>
            <strong>{result.score}</strong>
            <span>/100</span>
          </div>
        </div>
        <div className="verdict__action">
          <p>NEXT MOVE</p>
          <span>{verdictCopy.action}</span>
        </div>
      </div>

      <div className="metrics">
        <Metric
          eyebrow="REWARD / 奖励"
          value={result.reward.amount?.display ?? "NOT CONFIRMED"}
          note={result.reward.label}
          tone={result.reward.amount ? "good" : "warn"}
        />
        <Metric
          eyebrow="SOURCE / 来源"
          value={sourceLabel}
          note={
            result.reward.grade === "maintainer"
              ? "OWNER · MEMBER · COLLABORATOR"
              : result.reward.grade === "repository_label"
                ? "Repository metadata supports issue text"
                : "Untrusted amounts are ignored"
          }
          tone={result.reward.grade === "maintainer" ? "good" : "warn"}
        />
        <Metric
          eyebrow="LINKED PRs / 关联 PR"
          value={result.activePullRequests.length + " ACTIVE"}
          note={
            result.historicalPullRequests.length + " historical closed PR(s)"
          }
          tone={result.activePullRequests.length > 0 ? "bad" : "good"}
        />
        <Metric
          eyebrow="WORKER INTENT / 接单意向"
          value={String(result.intents.length)}
          note="First-person claims, not generic maintainer instructions"
          tone={result.intents.length > 0 ? "warn" : "good"}
        />
      </div>

      <div className="evidence-layout">
        <section className="reason-list" aria-labelledby="reason-heading">
          <div className="panel-heading">
            <p id="reason-heading">WHY THIS VERDICT</p>
            <span>{result.reasons.length} signals</span>
          </div>
          <ol>
            {result.reasons.map((reason, index) => (
              <li key={reason}>
                <span>{String(index + 1).padStart(2, "0")}</span>
                <p>{reason}</p>
              </li>
            ))}
          </ol>
        </section>

        <section className="evidence-links" aria-labelledby="evidence-heading">
          <div className="panel-heading">
            <p id="evidence-heading">EVIDENCE LINKS</p>
            <span>Open source</span>
          </div>
          <div className="evidence-links__list">
            {result.evidence.map((item) => (
              <a
                href={item.url}
                key={item.label + ":" + item.url}
                target="_blank"
                rel="noreferrer"
                data-kind={item.kind}
              >
                <span>{item.label}</span>
                <span aria-hidden="true">↗</span>
              </a>
            ))}
          </div>
        </section>
      </div>

      {result.intents.length > 0 && (
        <section className="intent-list" aria-labelledby="intent-heading">
          <div className="panel-heading">
            <p id="intent-heading">WORKER INTENT EXCERPTS</p>
            <span>First-person signals</span>
          </div>
          <div>
            {result.intents.map((intent) => (
              <a
                href={intent.url}
                target="_blank"
                rel="noreferrer"
                key={intent.url}
              >
                <strong>@{intent.author}</strong>
                <span>{intent.excerpt}</span>
              </a>
            ))}
          </div>
        </section>
      )}

      {result.warnings.length > 0 && (
        <section className="warnings" aria-labelledby="warning-heading">
          <p id="warning-heading">CAUTION / 注意</p>
          <ul>
            {result.warnings.map((warning) => (
              <li key={warning}>{warning}</li>
            ))}
          </ul>
        </section>
      )}

      <div className="observation">
        <span>
          <strong>OBSERVED</strong> {localDate(result.observedAt)}
        </span>
        <span>
          <strong>EVIDENCE</strong>{" "}
          {result.commentsComplete && result.timelineComplete
            ? "COMPLETE"
            : "INCOMPLETE"}
        </span>
        <span>
          <strong>GITHUB RATE</strong> {rateLabel(result.rateLimit)}
        </span>
        <span>
          <strong>RESET</strong> {localDate(result.rateLimit.resetAt)}
        </span>
      </div>
    </article>
  );
}
