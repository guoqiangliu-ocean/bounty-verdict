import Link from "next/link";

const exampleRequest = `curl -sS -X POST https://YOUR-DOMAIN/v1/vet \\
  -H "content-type: application/json" \\
  -d '{"issue_url":"https://github.com/eigenwallet/core/issues/431","claimed_reward":"1 XMR"}'`;

const exampleResponse = `{
  "ok": true,
  "version": "v1",
  "result": {
    "verdict": "GO | CONDITIONAL | UNKNOWN | NO_GO",
    "score": 0,
    "evidence_status": { "complete": true },
    "recommended_action": "..."
  }
}`;

export default function DocsPage() {
  return (
    <main
      style={{
        maxWidth: 900,
        margin: "0 auto",
        padding: "64px 24px 96px",
        color: "#e8f1ed",
        fontFamily: "var(--font-geist-sans), system-ui, sans-serif",
      }}
    >
      <p style={{ color: "#6fe7b8", letterSpacing: "0.14em" }}>
        BOUNTYVERDICT / PUBLIC API
      </p>
      <h1 style={{ fontSize: "clamp(2.4rem, 7vw, 5rem)", margin: "12px 0" }}>
        Evidence before engineering.
      </h1>
      <p style={{ maxWidth: 720, color: "#aebdb6", lineHeight: 1.7 }}>
        One free, read-only A2MCP-compatible endpoint turns a public GitHub
        bounty issue into a deterministic, source-linked claimability verdict.
        It never connects a wallet or guarantees payment.
      </p>

      <section style={{ marginTop: 56 }}>
        <h2>POST /v1/vet</h2>
        <p style={{ color: "#aebdb6", lineHeight: 1.7 }}>
          Required: <code>issue_url</code>. Optional: <code>claimed_reward</code>.
          A complete result returns HTTP 200. Invalid input, private repositories,
          rate limits, and upstream failures return structured non-200 errors.
        </p>
        <pre style={codeStyle}><code>{exampleRequest}</code></pre>
        <pre style={codeStyle}><code>{exampleResponse}</code></pre>
      </section>

      <section style={{ marginTop: 48 }}>
        <h2>Decision semantics</h2>
        <ul style={{ color: "#aebdb6", lineHeight: 1.9 }}>
          <li><strong>GO</strong>: no hard blocker found; confirm with the maintainer before work.</li>
          <li><strong>CONDITIONAL</strong>: potentially viable, but material risk remains.</li>
          <li><strong>UNKNOWN</strong>: evidence collection was incomplete; the engine fails closed.</li>
          <li><strong>NO_GO</strong>: closed, assigned, claimed, held, or actively implemented elsewhere.</li>
        </ul>
      </section>

      <p style={{ marginTop: 56 }}>
        <a href="/openapi.json" style={{ color: "#6fe7b8" }}>OpenAPI 3.1 specification</a>
        {" · "}
        <Link href="/" style={{ color: "#6fe7b8" }}>Interactive dashboard</Link>
      </p>
    </main>
  );
}

const codeStyle = {
  overflowX: "auto" as const,
  marginTop: 20,
  padding: 20,
  border: "1px solid #23352e",
  borderRadius: 14,
  background: "#0d1512",
  color: "#c8f7e4",
  lineHeight: 1.6,
};
