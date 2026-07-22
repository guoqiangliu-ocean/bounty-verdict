# BountyVerdict Web

Public web and A2MCP-ready API surface for BountyVerdict, an evidence-first Web3 GitHub bounty triage tool.

Paste a public GitHub issue URL to inspect:

- trusted reward evidence from maintainers or repository bounty labels;
- active versus historical cross-referenced pull requests;
- assignees and first-person work-intent comments;
- incomplete comment or timeline evidence;
- a deterministic `GO`, `CONDITIONAL`, `UNKNOWN`, or `NO_GO` result.

The application is read-only. It never connects a wallet, changes a repository, or guarantees payment.

## API

`POST /v1/vet`

```json
{
  "issue_url": "https://github.com/eigenwallet/core/issues/431"
}
```

The endpoint returns HTTP 200 with `{ "ok": true, "version": "v1", "result": ... }` when the public evidence was collected. Invalid input and GitHub upstream failures return structured non-200 errors. `OPTIONS /v1/vet` supports public CORS and `GET /health` exposes a deployment health check.

`GET /docs` provides human-readable usage notes and `GET /openapi.json` exposes the OpenAPI 3.1 contract.

GitHub comments and timeline records are paginated with a fixed request budget. If either evidence stream is incomplete, the engine fails closed and cannot return `GO`.

## Local development

Requires Node.js 22.13 or newer.

```bash
npm ci
npm run dev
```

## Verification

```bash
npm run lint
npm test
```

`npm test` performs a production vinext build, checks the rendered product shell, validates the health and API routes, and confirms that the disposable starter UI is absent.

## Cloudflare Workers

The checked-in `wrangler.jsonc` deploys the vinext worker and static assets. Generate or inspect deployment configuration without publishing:

```bash
node node_modules/vinext/dist/cli.js deploy --dry-run --name bounty-verdict
```

An actual public deployment is an explicit release action and is intentionally not part of the test command.

After deployment, run the same HTTP 200 compliance check expected for a free OKX.AI A2MCP endpoint:

```bash
npm run smoke:public -- https://your-deployment.example
```
