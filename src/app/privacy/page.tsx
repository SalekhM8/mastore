import { Prose } from "@/components/marketing/Site";

export const metadata = { title: "Privacy policy" };

export default async function PrivacyPage(props: PageProps<"/privacy">) {
  // ?app=1: opened from the phone app, without the site's header and footer.
  const bare = (await props.searchParams).app === "1";
  return (
    <Prose eyebrow="Legal" title="Privacy policy" updated="18 October 2026" bare={bare}>
      <p>
        This policy explains what Mastore HQ ("Mastore", "we") collects, why, and what we do with it. Mastore is
        operated by Salekh Ventures Ltd, registered in England and Wales, company number 16500570, registered office 66
        Gladstone Road, Sparkbrook, Birmingham, England, B11 1LW. We are the data controller for the information
        described here. Contact: <a href="mailto:security@mastorehq.com">security@mastorehq.com</a>.
      </p>

      <h2>What Mastore is</h2>
      <p>
        Mastore is a multi-channel inventory and listing service for online sellers. A seller connects their marketplace
        accounts, and Mastore keeps their listings, stock and prices consistent across those marketplaces on their
        instruction.
      </p>

      <h2>Information we collect</h2>
      <ul>
        <li>
          <strong>Account information.</strong> Your email address and, if you choose one, a password, so you can sign
          in. Your workspace name.
        </li>
        <li>
          <strong>Marketplace connections.</strong> When you authorise Mastore on a marketplace, the marketplace gives
          us an access token for your account. We store it encrypted and use it only to perform the actions you have
          asked for. We never see or store your marketplace password.
        </li>
        <li>
          <strong>Listing and stock data.</strong> Your products, listings, prices, quantities and cost prices, imported
          from your marketplaces or entered by you.
        </li>
        <li>
          <strong>Order data needed for stock.</strong> When an item sells, we record the marketplace's order and line
          identifiers, the item, the quantity and the price, so stock can be updated. We do not store buyer names,
          delivery addresses, email addresses or phone numbers.
        </li>
        <li>
          <strong>Service logs.</strong> Technical records of requests to our service, including IP addresses, for
          security and troubleshooting. Retained for 30 days.
        </li>
        <li>
          <strong>Billing.</strong> Payment card details are collected and held by our payment processor, Stripe. We
          store only your plan, your subscription status and the last four digits of the card.
        </li>
        <li>
          <strong>Where you found us.</strong> If you arrived from one of our ads or social posts, the short campaign
          tag in that link (for example "tt-mastore"), stored with your workspace. It identifies the ad, not you.
        </li>
        <li>
          <strong>Survey answers.</strong> If you answer a one-click question in one of our emails (for example how
          disappointed you would be without Mastore), we store your answer against your workspace.
        </li>
      </ul>

      <h2>Why we use it, and the legal basis</h2>
      <ul>
        <li>To provide the service you signed up for: performance of a contract.</li>
        <li>To keep the service secure and to investigate abuse: our legitimate interests.</li>
        <li>To bill you and to keep accounting records: performance of a contract and legal obligation.</li>
        <li>
          To tell you about changes to the service, and to send emails about your trial, your plan and your weekly
          sales: performance of a contract. You can turn the weekly email off in your account. We do not send marketing
          email without consent.
        </li>
        <li>
          To learn which of our ads bring sellers to Mastore: your consent, given in the cookie banner. You can withdraw
          it at any time by clearing the "mastore_consent" cookie, which brings the banner back.
        </li>
      </ul>

      <h2>Marketplace data and platform policies</h2>
      <p>
        Data received from a marketplace is used only to provide Mastore's service to the seller whose account it came
        from. We do not pool it across sellers, sell it, or use it for advertising. Where a marketplace's developer
        policy imposes stricter requirements than this policy, we follow the stricter requirement.
      </p>

      <h2>Who we share it with</h2>
      <ul>
        <li>The marketplaces you connect, to carry out your instructions.</li>
        <li>
          Service providers who host and run Mastore: Supabase (database, hosted in London), Vercel (application
          hosting), Inngest (background jobs), Stripe (payments) and Resend (email delivery). Each is bound by contract
          to process data only on our instructions.
        </li>
        <li>
          Only if you accept advertising cookies: Meta Platforms Ireland and TikTok, through their pixels, which tell
          them that a visit, a sign-up or a plan choice came from one of our ads. We never pass them your name, email or
          any marketplace data.
        </li>
        <li>Authorities, where the law requires.</li>
      </ul>
      <p>We do not sell personal data.</p>

      <h2>International transfers</h2>
      <p>
        Your data is stored in the United Kingdom or the European Union. Some providers operate globally; where data
        leaves the UK, we rely on the UK International Data Transfer Agreement or adequacy regulations.
      </p>

      <h2>How long we keep it</h2>
      <ul>
        <li>
          Account, catalogue and stock data: for as long as your account is open, then deleted within 30 days of
          closure.
        </li>
        <li>Order identifiers: 12 months, for stock reconciliation and dispute resolution.</li>
        <li>
          Marketplace tokens: deleted immediately when you disconnect a marketplace, and when your account closes (30
          days after you ask to close it).
        </li>
        <li>Service logs: 30 days.</li>
        <li>Billing records: 6 years, as UK tax law requires.</li>
      </ul>

      <h2>Marketplace account deletion requests</h2>
      <p>
        If a marketplace notifies us that a user has deleted their marketplace account, we delete the data we hold that
        came from that account within 30 days and record that we did so.
      </p>

      <h2>Security</h2>
      <p>
        Marketplace tokens are encrypted at rest with keys held outside the database. All traffic is encrypted in
        transit. Access to production systems requires multi-factor authentication. We will notify affected sellers and
        any marketplace whose policy requires it without undue delay after becoming aware of a breach.
      </p>

      <h2>Your rights</h2>
      <p>
        Under UK GDPR you can ask for a copy of your data, ask us to correct or delete it, object to or restrict
        processing, and ask for it in a portable form. Email{" "}
        <a href="mailto:security@mastorehq.com">security@mastorehq.com</a>. You can also complain to the Information
        Commissioner's Office at ico.org.uk.
      </p>

      <h2 id="cookies">Cookies</h2>
      <p>Strictly necessary cookies, used whatever you choose:</p>
      <ul>
        <li>Sign-in cookies set by Supabase, to keep you signed in.</li>
        <li>A short-lived cookie that protects marketplace connections against forgery.</li>
        <li>"mastore_ws", which remembers the workspace you chose if you belong to more than one.</li>
        <li>"mastore_consent", which remembers your cookie choice for 6 months.</li>
      </ul>
      <p>
        Advertising cookies, only if you press Accept: the Meta pixel ("_fbp") and the TikTok pixel ("_ttp" and
        related), which measure which ads bring sellers to Mastore. Press Reject and neither pixel loads.
      </p>

      <h2>Changes</h2>
      <p>We will post changes here and, for material changes, email account holders before they take effect.</p>
    </Prose>
  );
}
