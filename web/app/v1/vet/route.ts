import { VetError, vetIssueUrl } from "../../lib/vet";

const CORS_HEADERS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
  "Access-Control-Allow-Headers": "Content-Type",
  "Access-Control-Max-Age": "86400",
};

function json(body: unknown, status = 200) {
  return Response.json(body, {
    status,
    headers: {
      ...CORS_HEADERS,
      "Cache-Control": "no-store",
      "X-Content-Type-Options": "nosniff",
    },
  });
}

export async function OPTIONS() {
  return new Response(null, {
    status: 204,
    headers: CORS_HEADERS,
  });
}

export async function POST(request: Request) {
  try {
    const rawBody = await request.text();
    if (rawBody.length > 2_048) {
      return json(
        {
          ok: false,
          error: {
            code: "BODY_TOO_LARGE",
            message: "Request body exceeds 2 KB.",
          },
        },
        413,
      );
    }

    let body: unknown;
    try {
      body = JSON.parse(rawBody);
    } catch {
      return json(
        {
          ok: false,
          error: {
            code: "INVALID_JSON",
            message: "Request body must be valid JSON.",
          },
        },
        400,
      );
    }
    const issueUrl =
      typeof body === "object" &&
      body !== null &&
      "issue_url" in body &&
      typeof body.issue_url === "string"
        ? body.issue_url
        : null;
    if (!issueUrl) {
      return json(
        {
          ok: false,
          error: {
            code: "INVALID_REQUEST",
            message: "JSON body must contain a non-empty issue_url string.",
          },
        },
        400,
      );
    }

    const result = await vetIssueUrl(issueUrl, request.signal);
    return json({
      ok: true,
      version: "v1",
      result,
    });
  } catch (error) {
    if (error instanceof VetError) {
      return json(
        {
          ok: false,
          error: {
            code:
              error.status === 404
                ? "ISSUE_NOT_FOUND"
                : error.status === 400
                  ? "INVALID_ISSUE_URL"
                  : "GITHUB_UPSTREAM_ERROR",
            message: error.message,
          },
        },
        error.status,
      );
    }
    return json(
      {
        ok: false,
        error: {
          code: "INTERNAL_ERROR",
          message: "The evidence check could not be completed.",
        },
      },
      500,
    );
  }
}
