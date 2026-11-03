/** Which commit is serving, so a check after a deploy can tell when it is live. */
export function GET(): Response {
  return Response.json(
    { sha: process.env.VERCEL_GIT_COMMIT_SHA ?? null, env: process.env.VERCEL_ENV ?? "local" },
    { headers: { "Cache-Control": "no-store" } },
  );
}
