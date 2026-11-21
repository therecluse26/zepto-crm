import { PRODUCT_NAME } from "../../shared/config";

/**
 * The page that the Worker serves when Cloudflare Access is not configured.
 * It is static text. It reads nothing from the database.
 */
export function setupPage(): string {
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${PRODUCT_NAME} — setup</title>
<style>
  :root { color-scheme: light dark; }
  body { font: 15px/1.6 system-ui, sans-serif; max-width: 40rem; margin: 4rem auto; padding: 0 1.25rem; }
  h1 { font-size: 1.25rem; }
  code { font: 13px ui-monospace, monospace; padding: .1em .3em; border: 1px solid color-mix(in srgb, currentColor 20%, transparent); border-radius: 4px; overflow-wrap: break-word; }
  li { margin: .5rem 0; }
</style>
</head>
<body>
<h1>${PRODUCT_NAME} is installed. Sign-in is not set up.</h1>
<p>The app serves no data until Cloudflare Access protects it.</p>
<ol>
  <li>In the Cloudflare dashboard, open <strong>Zero Trust → Access controls → Applications</strong> and add a self-hosted application for this address.</li>
  <li>Add a policy that allows the people of your team.</li>
  <li>Copy the <strong>Application Audience (AUD) Tag</strong> and your team domain (<code>https://&lt;team&gt;.cloudflareaccess.com</code>).</li>
  <li>In <strong>Workers &amp; Pages → this Worker → Settings → Variables and Secrets</strong>, add the secrets <code>ACCESS_TEAM_DOMAIN</code> and <code>ACCESS_AUD</code>.</li>
  <li>Open this address again.</li>
</ol>
<p>The README of the project has each step in detail.</p>
</body>
</html>`;
}
