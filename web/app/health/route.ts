export async function GET() {
  return Response.json(
    {
      status: "ok",
      service: "bountyverdict",
      version: "v1",
      capabilities: ["github_public_issue_vetting"],
      observed_at: new Date().toISOString(),
    },
    {
      headers: {
        "Access-Control-Allow-Origin": "*",
        "Cache-Control": "no-store",
        "X-Content-Type-Options": "nosniff",
      },
    },
  );
}
