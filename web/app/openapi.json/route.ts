const specification = {
  openapi: "3.1.0",
  info: {
    title: "BountyVerdict API",
    version: "1.0.0",
    description:
      "Read-only evidence triage for public GitHub bounty issues. A verdict is not a payment guarantee.",
  },
  servers: [{ url: "/", description: "Current deployment" }],
  paths: {
    "/health": {
      get: {
        summary: "Deployment health check",
        responses: {
          "200": { description: "Service is available" },
        },
      },
    },
    "/v1/vet": {
      post: {
        summary: "Vet one public GitHub bounty issue",
        description:
          "Collects public issue, comment, assignee, label, and timeline evidence and returns an inspectable verdict.",
        requestBody: {
          required: true,
          content: {
            "application/json": {
              schema: {
                type: "object",
                additionalProperties: false,
                required: ["issue_url"],
                properties: {
                  issue_url: {
                    type: "string",
                    format: "uri",
                    example: "https://github.com/eigenwallet/core/issues/431",
                  },
                  claimed_reward: {
                    type: "string",
                    maxLength: 120,
                    example: "1 XMR",
                  },
                },
              },
            },
          },
        },
        responses: {
          "200": {
            description: "Evidence collection completed",
            content: {
              "application/json": {
                schema: {
                  type: "object",
                  required: ["ok", "version", "result"],
                  properties: {
                    ok: { const: true },
                    version: { const: "v1" },
                    result: { type: "object" },
                  },
                },
              },
            },
          },
          "400": { description: "Invalid JSON or issue URL" },
          "403": { description: "Repository is not publicly accessible" },
          "429": { description: "GitHub public API rate limit reached" },
          "502": { description: "GitHub upstream request failed" },
        },
      },
      options: {
        summary: "CORS preflight",
        responses: { "204": { description: "Preflight accepted" } },
      },
    },
  },
} as const;

export async function GET() {
  return Response.json(specification, {
    headers: {
      "Access-Control-Allow-Origin": "*",
      "Cache-Control": "public, max-age=300",
      "X-Content-Type-Options": "nosniff",
    },
  });
}
