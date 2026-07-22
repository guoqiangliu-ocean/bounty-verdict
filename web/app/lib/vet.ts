export type Verdict = "GO" | "CONDITIONAL" | "UNKNOWN" | "NO_GO";
type SourceGrade = "maintainer" | "repository_label" | "none";

type GitHubUser = {
  login: string;
  html_url?: string;
  type?: string;
};

type GitHubIssue = {
  number: number;
  title: string;
  body: string | null;
  state: "open" | "closed";
  html_url: string;
  author_association?: string;
  user: GitHubUser;
  labels: Array<string | { name?: string }>;
  assignees?: GitHubUser[];
  pull_request?: unknown;
};

type GitHubComment = {
  body: string;
  html_url: string;
  created_at: string;
  author_association?: string;
  user: GitHubUser | null;
};

type TimelineEvent = {
  event?: string;
  source?: {
    issue?: {
      html_url?: string;
      state?: "open" | "closed";
      pull_request?: { html_url?: string };
    };
  };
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

export type AnalysisResult = {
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

export class VetError extends Error {
  status: number;

  constructor(message: string, status = 500) {
    super(message);
    this.name = "VetError";
    this.status = status;
  }
}

const TRUSTED = new Set(["OWNER", "MEMBER", "COLLABORATOR"]);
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
].join("|");
const MAX_PAGES = 5;

function trusted(association?: string) {
  return TRUSTED.has((association ?? "").toUpperCase());
}

function parseAmounts(text: string): ParsedAmount[] {
  const found: Array<ParsedAmount & { index: number }> = [];
  const patterns = [
    new RegExp(
      "(?:^|[^A-Z0-9_])(?<currency>\\$|" +
        CURRENCIES +
        ")\\s*[:=]?\\s*(?<value>\\d[\\d,]*(?:\\.\\d+)?)\\s*(?<suffix>[kKmM])?",
      "gi",
    ),
    new RegExp(
      "(?:^|[^A-Z0-9_])(?<value>\\d[\\d,]*(?:\\.\\d+)?)\\s*(?<suffix>[kKmM])?\\s*(?<currency>" +
        CURRENCIES +
        ")\\b",
      "gi",
    ),
  ];
  for (const pattern of patterns) {
    for (const match of text.matchAll(pattern)) {
      const raw = match.groups?.value;
      const rawCurrency = match.groups?.currency;
      if (!raw || !rawCurrency) continue;
      const base = Number(raw.replaceAll(",", ""));
      if (!Number.isFinite(base) || base <= 0) continue;
      const suffix = match.groups?.suffix?.toLowerCase();
      const value = base * (suffix === "k" ? 1_000 : suffix === "m" ? 1_000_000 : 1);
      const currency = rawCurrency === "$" ? "USD" : rawCurrency.toUpperCase();
      found.push({
        value,
        currency,
        display:
          new Intl.NumberFormat("en-US", {
            maximumFractionDigits: value < 10 ? 4 : 2,
          }).format(value) +
          " " +
          currency,
        index: match.index ?? 0,
      });
    }
  }
  const unique = new Map<string, ParsedAmount & { index: number }>();
  found.forEach((amount) =>
    unique.set(
      amount.index + ":" + amount.value + ":" + amount.currency,
      amount,
    ),
  );
  return [...unique.values()]
    .sort((a, b) => a.index - b.index)
    .map((amount) => ({
      value: amount.value,
      currency: amount.currency,
      display: amount.display,
    }));
}

function labels(issue: GitHubIssue) {
  return issue.labels.map((label) =>
    typeof label === "string" ? label : label.name ?? "",
  );
}

function selectReward(
  issue: GitHubIssue,
  comments: GitHubComment[],
): RewardSelection {
  const issueAmounts = parseAmounts(issue.title + "\n" + (issue.body ?? ""));
  const hasBountyLabel = labels(issue).some((label) => BOUNTY_LABEL.test(label));
  const trustedIssue = trusted(issue.author_association);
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
  for (const comment of [...comments].sort((a, b) =>
    a.created_at.localeCompare(b.created_at),
  )) {
    const amounts = parseAmounts(comment.body);
    if (!trusted(comment.author_association)) {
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
    } else if (amounts.length > 0 && REWARD_CONTEXT.test(comment.body)) {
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

function linkedPullRequests(events: TimelineEvent[]) {
  const unique = new Map<string, LinkedPullRequest>();
  events.forEach((event) => {
    if (event.event !== "cross-referenced") return;
    const source = event.source?.issue;
    if (!source?.pull_request) return;
    const url = source.html_url ?? source.pull_request.html_url;
    if (!url) return;
    unique.set(url, {
      url,
      state: source.state === "open" ? "open" : "closed",
    });
  });
  return [...unique.values()];
}

function workerIntents(comments: GitHubComment[]): IntentSignal[] {
  return comments
    .filter((comment) => {
      const login = comment.user?.login ?? "";
      const bot =
        comment.user?.type === "Bot" || login.toLowerCase().endsWith("[bot]");
      return !bot && WORKER_INTENT.test(comment.body);
    })
    .map((comment) => ({
      author: comment.user?.login ?? "unknown",
      url: comment.html_url,
      excerpt:
        comment.body.replace(/\s+/g, " ").trim().slice(0, 120) ||
        "Intent comment",
    }));
}

function hasActiveHold(issue: GitHubIssue, comments: GitHubComment[]) {
  const issueAuthority =
    trusted(issue.author_association) ||
    labels(issue).some((label) => BOUNTY_LABEL.test(label));
  let hold =
    issueAuthority && HOLD_WORDS.test(issue.title + "\n" + (issue.body ?? ""));
  for (const comment of [...comments].sort((a, b) =>
    a.created_at.localeCompare(b.created_at),
  )) {
    if (!trusted(comment.author_association)) continue;
    if (HOLD_WORDS.test(comment.body)) hold = true;
    if (RELEASE_WORDS.test(comment.body)) hold = false;
  }
  return hold;
}

function parseHeaderNumber(value: string | null) {
  if (value === null) return null;
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : null;
}

function responseRate(response: Response): RateLimit {
  const reset = parseHeaderNumber(response.headers.get("x-ratelimit-reset"));
  return {
    limit: parseHeaderNumber(response.headers.get("x-ratelimit-limit")),
    remaining: parseHeaderNumber(
      response.headers.get("x-ratelimit-remaining"),
    ),
    resetAt:
      reset !== null && reset > 0
        ? new Date(reset * 1_000).toISOString()
        : null,
    resource: response.headers.get("x-ratelimit-resource"),
  };
}

function lowestRate(rates: RateLimit[]): RateLimit {
  if (rates.length === 0) {
    return { limit: null, remaining: null, resetAt: null, resource: null };
  }
  return rates.reduce((lowest, current) => {
    if (lowest.remaining === null) return current;
    if (current.remaining === null) return lowest;
    return current.remaining < lowest.remaining ? current : lowest;
  });
}

function nextPage(link: string | null) {
  if (!link) return null;
  for (const part of link.split(",")) {
    const match = part.match(/<([^>]+)>;\s*rel="([^"]+)"/);
    if (match?.[2] === "next") return match[1];
  }
  return null;
}

async function githubJson<T>(
  url: string,
  rates: RateLimit[],
  signal?: AbortSignal,
) {
  const response = await fetch(url, {
    headers: {
      Accept: "application/vnd.github+json",
      "X-GitHub-Api-Version": "2022-11-28",
      "User-Agent": "BountyVerdict/0.1",
    },
    signal,
  });
  rates.push(responseRate(response));
  if (!response.ok) {
    const message =
      response.status === 403
        ? "GitHub refused the request or the public API rate limit was exhausted."
        : response.status === 404
          ? "The public issue was not found. Private repositories are not accessible."
          : "GitHub API returned HTTP " + response.status + ".";
    throw new VetError(message, response.status === 404 ? 404 : 502);
  }
  return { data: (await response.json()) as T, response };
}

async function githubPages<T>(
  firstUrl: string,
  rates: RateLimit[],
  signal?: AbortSignal,
): Promise<PageResult<T>> {
  const items: T[] = [];
  let url: string | null = firstUrl;
  for (let page = 1; page <= MAX_PAGES && url; page += 1) {
    try {
      const { data, response } = await githubJson<T[]>(url, rates, signal);
      if (!Array.isArray(data)) {
        return {
          items,
          complete: false,
          error: "GitHub returned an unexpected collection response.",
        };
      }
      items.push(...data);
      url = nextPage(response.headers.get("link"));
      if (!url) return { items, complete: true, error: null };
    } catch (error) {
      if (signal?.aborted) throw error;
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
        : "More than " +
          MAX_PAGES * 100 +
          " records exist; evidence is incomplete.",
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
  const pullRequests = linkedPullRequests(timelinePage.items);
  const activePullRequests = pullRequests.filter((pr) => pr.state === "open");
  const historicalPullRequests = pullRequests.filter(
    (pr) => pr.state === "closed",
  );
  const intents = workerIntents(commentsPage.items);
  const assigneeCount = issue.assignees?.length ?? 0;
  const holdActive = hasActiveHold(issue, commentsPage.items);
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
      "发现 " +
        activePullRequests.length +
        " 个活跃关联 PR / active linked PRs found.",
    );
    score -= 70;
  }
  if (assigneeCount > 0) {
    reasons.push(
      "已有 " + assigneeCount + " 位受让人 / issue already has assignees.",
    );
    score -= 60;
  }
  if (holdActive) {
    reasons.push(
      "维护者的最新状态为暂停或已认领 / maintainer hold is active.",
    );
    score -= 70;
  }
  if (intents.length > 0) {
    reasons.push(
      "发现 " +
        intents.length +
        " 条第一人称接单意向 / first-person worker intents found.",
    );
    score -= Math.min(45, 18 + intents.length * 7);
  }
  if (!reward.amount) {
    reasons.push(
      "没有可信的明确奖励金额 / no trusted explicit reward amount.",
    );
    score -= 35;
  } else {
    reasons.push(
      "可信奖励证据：" + reward.amount.display + " / trusted reward evidence.",
    );
  }
  if (historicalPullRequests.length > 0) {
    reasons.push(
      "有 " +
        historicalPullRequests.length +
        " 个已关闭的历史 PR；不作为活跃抢单，但需人工复核。",
    );
    score -= Math.min(24, 8 + historicalPullRequests.length * 4);
  }
  if (!evidenceComplete) {
    reasons.push(
      "评论或时间线证据不完整，系统关闭 GO / evidence incomplete; GO disabled.",
    );
    score = Math.min(score, 40);
  }
  if (!commentsPage.complete) {
    warnings.push(
      "Comments incomplete: " +
        (commentsPage.error ?? "pagination limit reached"),
    );
  }
  if (!timelinePage.complete) {
    warnings.push(
      "Timeline incomplete: " +
        (timelinePage.error ?? "pagination limit reached"),
    );
  }
  if (reward.untrustedAmountObserved) {
    warnings.push(
      "Untrusted commenter/author amounts were observed and deliberately ignored.",
    );
  }
  if (reward.cancelled) {
    warnings.push(
      "The latest trusted reward statement cancels or removes the reward.",
    );
  }
  const rateLimit = lowestRate(rates);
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
      label: "Issue #" + issue.number,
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
      label: "Active PR " + (index + 1),
      url: pr.url,
      kind: "active",
    }),
  );
  historicalPullRequests.forEach((pr, index) =>
    evidence.push({
      label: "Historical PR " + (index + 1),
      url: pr.url,
      kind: "historical",
    }),
  );
  intents.forEach((intent) =>
    evidence.push({
      label: "Intent: @" + intent.author,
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

function parseIssueUrl(input: string) {
  if (input.length > 500) {
    throw new VetError("issue_url is too long.", 400);
  }
  const normalized = /^https?:\/\//i.test(input.trim())
    ? input.trim()
    : "https://" + input.trim();
  const match = normalized.match(
    /^https?:\/\/(?:www\.)?github\.com\/([^/]+)\/([^/]+)\/issues\/(\d+)(?:[/?#].*)?$/i,
  );
  if (!match) {
    throw new VetError(
      "Provide a public GitHub issue URL such as github.com/owner/repo/issues/123.",
      400,
    );
  }
  return { owner: match[1], repo: match[2], number: Number(match[3]) };
}

export async function vetIssueUrl(
  issueUrl: string,
  signal?: AbortSignal,
): Promise<AnalysisResult> {
  const target = parseIssueUrl(issueUrl);
  const rates: RateLimit[] = [];
  const apiRoot =
    "https://api.github.com/repos/" +
    encodeURIComponent(target.owner) +
    "/" +
    encodeURIComponent(target.repo) +
    "/issues/" +
    target.number;
  const { data: issue } = await githubJson<GitHubIssue>(
    apiRoot,
    rates,
    signal,
  );
  if (issue.pull_request) {
    throw new VetError(
      "The URL points to a pull request, not a GitHub issue.",
      400,
    );
  }
  const [commentsPage, timelinePage] = await Promise.all([
    githubPages<GitHubComment>(
      apiRoot + "/comments?per_page=100",
      rates,
      signal,
    ),
    githubPages<TimelineEvent>(
      apiRoot + "/timeline?per_page=100",
      rates,
      signal,
    ),
  ]);
  return analyze(
    issue,
    commentsPage,
    timelinePage,
    target.owner + "/" + target.repo,
    rates,
  );
}
