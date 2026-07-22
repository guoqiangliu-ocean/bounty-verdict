import assert from "node:assert/strict";
import { access, readFile } from "node:fs/promises";
import test from "node:test";

async function render() {
  const workerUrl = new URL("../dist/server/index.js", import.meta.url);
  workerUrl.searchParams.set("test", process.pid + "-" + Date.now());
  const { default: worker } = await import(workerUrl.href);

  return worker.fetch(
    new Request("http://localhost/", {
      headers: { accept: "text/html" },
    }),
    {
      ASSETS: {
        fetch: async () => new Response("Not found", { status: 404 }),
      },
    },
    {
      waitUntil() {},
      passThroughOnException() {},
    },
  );
}

async function workerFetch(path, init) {
  const workerUrl = new URL("../dist/server/index.js", import.meta.url);
  workerUrl.searchParams.set("test", process.pid + "-" + Date.now());
  const { default: worker } = await import(workerUrl.href);
  return worker.fetch(
    new Request("http://localhost" + path, init),
    {
      ASSETS: {
        fetch: async () => new Response("Not found", { status: 404 }),
      },
    },
    {
      waitUntil() {},
      passThroughOnException() {},
    },
  );
}

test("server-renders the BountyVerdict product shell", async () => {
  const response = await render();
  assert.equal(response.status, 200);
  assert.match(response.headers.get("content-type") ?? "", /^text\/html\b/i);

  const html = await response.text();
  assert.match(html, /<title>[^<]*BountyVerdict/i);
  assert.match(html, /Check the evidence/i);
  assert.match(html, /GitHub issue URL/i);
  assert.match(html, /id="issue-url"/i);
  assert.match(html, /NO WALLET/i);
  assert.match(html, /PUBLIC DATA ONLY/i);
  assert.match(html, /Evidence has a hierarchy/i);
  assert.doesNotMatch(html, /codex-preview/i);
  assert.doesNotMatch(html, /react-loading-skeleton/i);
});

test("ships the safety rules and removes the disposable starter", async () => {
  const [app, page, layout, packageJson, hosting] = await Promise.all([
    readFile(new URL("../app/BountyVerdictApp.tsx", import.meta.url), "utf8"),
    readFile(new URL("../app/page.tsx", import.meta.url), "utf8"),
    readFile(new URL("../app/layout.tsx", import.meta.url), "utf8"),
    readFile(new URL("../package.json", import.meta.url), "utf8"),
    readFile(new URL("../.openai/hosting.json", import.meta.url), "utf8"),
  ]);

  assert.match(app, /TRUSTED_ASSOCIATIONS/);
  assert.match(app, /OWNER/);
  assert.match(app, /MEMBER/);
  assert.match(app, /COLLABORATOR/);
  assert.match(app, /commentsPage\.complete && timelinePage\.complete/);
  assert.match(app, /event\.event !== "cross-referenced"/);
  assert.match(app, /source\.state === "open"/);
  assert.match(app, /untrustedAmountObserved/);
  assert.ok(app.includes("i\\s+would\\s+like\\s+to\\s+work"));
  assert.match(app, /fetch\("\/v1\/vet"/);
  assert.match(page, /BountyVerdictApp/);
  assert.match(layout, /Evidence-first Web3 bounty triage/);
  assert.doesNotMatch(packageJson, /react-loading-skeleton/);
  assert.deepEqual(JSON.parse(hosting), { d1: null, r2: null });

  await assert.rejects(
    access(
      new URL(
        "../app/_sites-preview/SkeletonPreview.tsx",
        import.meta.url,
      ),
    ),
  );
  await assert.rejects(
    access(new URL("../app/_sites-preview/preview.css", import.meta.url)),
  );
});

test("exposes health and validates the public vet API contract", async () => {
  const health = await workerFetch("/health");
  assert.equal(health.status, 200);
  assert.deepEqual(
    (await health.json()).capabilities,
    ["github_public_issue_vetting"],
  );

  const malformed = await workerFetch("/v1/vet", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: "{",
  });
  assert.equal(malformed.status, 400);
  assert.equal((await malformed.json()).error.code, "INVALID_JSON");

  const invalidUrl = await workerFetch("/v1/vet", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ issue_url: "https://example.com/not-github" }),
  });
  assert.equal(invalidUrl.status, 400);
  assert.equal((await invalidUrl.json()).error.code, "INVALID_ISSUE_URL");

  const preflight = await workerFetch("/v1/vet", { method: "OPTIONS" });
  assert.equal(preflight.status, 204);
  assert.equal(preflight.headers.get("access-control-allow-origin"), "*");

  const docs = await workerFetch("/docs", {
    headers: { accept: "text/html" },
  });
  assert.equal(docs.status, 200);
  assert.match(await docs.text(), /Evidence before engineering/i);

  const openapi = await workerFetch("/openapi.json");
  assert.equal(openapi.status, 200);
  const specification = await openapi.json();
  assert.equal(specification.openapi, "3.1.0");
  assert.ok(specification.paths["/v1/vet"]);
});
