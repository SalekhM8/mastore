/** Which commit is serving. Used by CI to know when a deploy is live before re-registering Inngest. */
export function GET(): Response {
  return Response.json(
    { sha: process.env.VERCEL_GIT_COMMIT_SHA ?? null, env: process.env.VERCEL_ENV ?? "local" },
    { headers: { "Cache-Control": "no-store" } },
  );
}
