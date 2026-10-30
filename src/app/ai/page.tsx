import { Prose } from "@/components/marketing/Site";

export const metadata = {
  title: "Mastore in Claude and ChatGPT",
  description:
    "Manage your Mastore shop by chatting: list products, change stock and prices, and check sales from Claude or ChatGPT.",
};

const PROMPTS = [
  "List the blue mug on eBay, Etsy and TikTok Shop at £18. I have 6.",
  "Create a product called Linen tote bag, £12, 10 in stock, with this photo.",
  "What sold this week, and which marketplace made the most?",
  "I broke the last vase, set its stock to 0.",
  "Change the tote bag's price to £11 on Etsy only.",
  "Any returns waiting? Put the unopened ones back on sale.",
  "End the tote bag on TikTok Shop, but keep it everywhere else.",
];

/** Public help for the Claude and ChatGPT connector: what it does, how to connect it, what to ask. */
export default function AiPage() {
  return (
    <Prose eyebrow="Help" title="Mastore in Claude and ChatGPT" updated="29 October 2026">
      <p>
        Connect Mastore to Claude or ChatGPT and manage your shop by chatting. Ask it to list a product, change stock or
        a price, add photos, or tell you what sold. It works on the same catalogue and the same stock count as Mastore,
        so every marketplace you have connected stays in step.
      </p>

      <h2>What you need</h2>
      <ul>
        <li>A Mastore account on the Growth or Pro plan (or a trial), and at least one marketplace connected.</li>
        <li>To be the workspace owner. Only the owner can connect an assistant.</li>
        <li>Claude (a paid plan) or ChatGPT.</li>
      </ul>

      <h2>Connect it to Claude</h2>
      <ol className="list-decimal pl-6">
        <li>In Claude, open Settings, then Connectors, and choose Add custom connector.</li>
        <li>
          Name it Mastore and enter <code>https://mastorehq.com/api/mcp</code>. Leave the other settings as they are.
        </li>
        <li>Choose Connect. Sign in to Mastore if asked, check the workspace name, then choose Allow.</li>
        <li>In a new chat, switch Mastore on from the tools menu.</li>
      </ol>

      <h2>Connect it to ChatGPT</h2>
      <ol className="list-decimal pl-6">
        <li>In ChatGPT, open Plugins, choose Add, then Add custom MCP server.</li>
        <li>
          Name it Mastore, enter <code>https://mastorehq.com/api/mcp</code> and choose OAuth for authentication.
        </li>
        <li>Sign in to Mastore if asked, check the workspace name, then choose Allow.</li>
        <li>In a new chat, switch Mastore on from the + menu.</li>
      </ol>

      <h2>Things to ask</h2>
      <ul>
        {PROMPTS.map((p) => (
          <li key={p}>“{p}”</li>
        ))}
      </ul>

      <h2>Photos</h2>
      <p>
        In ChatGPT, attach the photo to your message. In Claude, ask to add photos and Mastore shows a panel in the chat
        where you choose them. The first photo is the main one on every marketplace.
      </p>

      <h2>What it will ask you first</h2>
      <p>
        Removing a product, or ending a listing on a marketplace, always needs your yes in the chat first. Everything
        the assistant changes shows in your activity in Mastore, the same as a change you made yourself. A removed
        product can be restored from Removed products.
      </p>

      <h2>Disconnecting</h2>
      <p>
        In Mastore, open AI assistants and choose Disconnect AI assistants. Every connected assistant is signed out at
        once. You can also remove Mastore from the assistant's own settings.
      </p>

      <h2>Your data</h2>
      <p>
        The assistant only receives what your requests ask for, and never your buyers' names, addresses or contact
        details. The details are in our <a href="/privacy#ai-assistants">privacy policy</a>.
      </p>

      <h2>Help</h2>
      <p>
        Something not working? <a href="/contact">Contact us</a> and tell us roughly when it happened.
      </p>
    </Prose>
  );
}
