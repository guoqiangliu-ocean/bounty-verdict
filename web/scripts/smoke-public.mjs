import assert from "node:assert/strict";

const rawBaseUrl = process.argv[2];

if (!rawBaseUrl) {
  console.error("Usage: npm run smoke:public -- https://your-deployment.example");
  process.exit(2);
}

const baseUrl = new URL(rawBaseUrl);
assert.equal(baseUrl.protocol, "https:", "public deployment must use HTTPS");
baseUrl.pathname = baseUrl.pathname.replace(/\/$/, "");

async function request(path, init) {
  const response = await fetch(new URL(path, baseUrl), init);
  const text = await response.text();
  return { response, text };
}

const health = await request("/health");
assert.equal(health.response.status, 200, `health returned ${health.response.status}`);
const healthPayload = JSON.parse(health.text);
assert.equal(healthPayload.status, "ok");
assert.equal(healthPayload.service, "bountyverdict");

const docs = await request("/docs", { headers: { accept: "text/html" } });
assert.equal(docs.response.status, 200, `docs returned ${docs.response.status}`);
assert.match(docs.text, /Evidence before engineering/i);

const openapi = await request("/openapi.json");
assert.equal(openapi.response.status, 200, `OpenAPI returned ${openapi.response.status}`);
const specification = JSON.parse(openapi.text);
assert.equal(specification.openapi, "3.1.0");
assert.ok(specification.paths["/v1/vet"]);

const preflight = await request("/v1/vet", { method: "OPTIONS" });
assert.equal(preflight.response.status, 204);
assert.equal(preflight.response.headers.get("access-control-allow-origin"), "*");

const verdict = await request("/v1/vet", {
  method: "POST",
  headers: { "content-type": "application/json" },
  body: JSON.stringify({
    issue_url: "https://github.com/haveno-dex/haveno/issues/1093",
    claimed_reward: "1 XMR",
  }),
});
assert.equal(verdict.response.status, 200, `vet returned ${verdict.response.status}: ${verdict.text}`);
const verdictPayload = JSON.parse(verdict.text);
assert.equal(verdictPayload.ok, true);
assert.equal(verdictPayload.version, "v1");
assert.ok(verdictPayload.result);

console.log(JSON.stringify({
  ok: true,
  deployment: baseUrl.origin,
  checks: ["https", "health", "docs", "openapi", "cors", "live-vet"],
  verdict: verdictPayload.result.verdict,
  score: verdictPayload.result.score,
}, null, 2));
