/**
 * OpenAI's domain check for publishing Mastore in ChatGPT's plugin directory: it fetches this path and
 * expects the token its submission portal shows. The token is set as OPENAI_APPS_CHALLENGE in Vercel.
 */
export function GET(): Response {
  const token = process.env.OPENAI_APPS_CHALLENGE?.trim();
  if (!token) return new Response("Not set up", { status: 404 });
  return new Response(token, { headers: { "Content-Type": "text/plain; charset=utf-8", "Cache-Control": "no-store" } });
}
