# crm

A CRM for a small team that the team hosts in its own Cloudflare account. It has one deploy button, no
server, no seat limit, no record cap and no feature gate. On the Cloudflare free plan it costs nothing.

![The deals board](docs/images/deals-board.png)

[![Deploy to Cloudflare](https://deploy.workers.cloudflare.com/button)](https://deploy.workers.cloudflare.com/?url=https://github.com/therecluse26/zepto-crm)

## What you get

- **People, companies and deals**, linked to each other, with custom fields and tags.
- **Pipelines** with your own stages. A board and a table for deals. Won and lost with a reason.
- **A timeline** on each record: notes, calls, meetings, emails and each change.
- **Tasks** with due dates and owners.
- **Table views** with filters, sort, column choice and saved views.
- **Search** across people, companies, deals and notes.
- **CSV import** with column mapping and duplicate control. **CSV export** of each view.
- **Merge** of two duplicates. The timeline of both stays.
- **A dashboard**: open pipeline, won deals, activity for each member.
- **Email logging**: put the address of the CRM in Bcc, or forward an email to it.
- **A shared inbox**: customers write to one address, and members reply from the CRM.
- **Lead capture**: a form on your website creates a person.
- **Webhooks**: inbound (with a Cal.com adapter) and outbound (signed).
- **A REST API and an MCP server**, so scripts and AI assistants can work in the CRM.
- **Two roles** (admin, member), an audit log, light and dark themes, keyboard shortcuts, a phone layout.

One deployment is for one team.

## What it costs

The CRM uses one Cloudflare Worker, one D1 database and one Cron Trigger. All three are in the free plan.

| Limit of the free plan | Value                  | What it means                                                                                   |
| ---------------------- | ---------------------- | ----------------------------------------------------------------------------------------------- |
| Worker requests        | 100,000 each day       | Enough for a team of tens of people. The files of the web app do not count.                     |
| Database rows written  | 100,000 each day       | About 20,000 edits each day. A large import pauses at 80,000 and continues the next day.        |
| Database rows read     | 5 million each day     | Lists read one page at a time.                                                                  |
| Database size          | 500 MB                 | Measured: 50,000 people use about 16 MB. Timeline entries and stored emails use the most space. |
| CPU time               | 10 ms for each request | Not measurable on a local computer. See "What is not verified".                                 |

Replies from the inbox need an email provider. Resend and Brevo have free plans; without a provider,
members reply from their own mail program.

Sign-in uses Cloudflare Access on the Zero Trust Free plan. Cloudflare asks for payment details when you
start Zero Trust, and states that it does not charge them on the free plan.

[docs/free-tier-budget.md](docs/free-tier-budget.md) has every limit, the measured cost of each action and
what happens when a limit is reached.

## Deploy

You need a Cloudflare account. A domain in that account is optional for the CRM itself. Inbound email
needs a domain that uses Cloudflare DNS. See the table in "Set up Cloudflare Access".

1. Select the **Deploy to Cloudflare** button.
2. Cloudflare copies the repository into your GitHub or GitLab account and creates the D1 database.
3. Cloudflare asks for two secrets: `ACCESS_TEAM_DOMAIN` and `ACCESS_AUD`. Leave them empty for now. If
   the page does not accept an empty value, enter `none` for each.
4. Cloudflare builds and deploys. The deploy command applies the database migrations.
5. Open the address of the Worker. You see the setup page. **The app serves no data until sign-in is set
   up.** Continue with the next section.

### Deploy from a terminal

```sh
pnpm install
npx wrangler login
pnpm build
npx wrangler deploy     # the first time only: this creates the D1 database
pnpm run deploy         # applies the migrations, then deploys
```

The first plain `wrangler deploy` is necessary because the migration command needs a database that
exists. Wrangler finds the database by its name later, so `wrangler.jsonc` does not change.

If the first `wrangler deploy` ends with the error "This Worker does not exist on your account", wait
one minute and run it again. Cloudflare needs a short time before a new Worker shows in its API.

## Set up Cloudflare Access

Cloudflare Access is the sign-in of the CRM. The Worker checks the Access token on each request. Without
the two secrets, the Worker **fails closed**: it serves a setup page and no data.

There are two paths. Use path A if you have a domain in your Cloudflare account. Use path B if you have no
domain.

|                                                    | Path A: your own domain            | Path B: the `workers.dev` address |
| -------------------------------------------------- | ---------------------------------- | --------------------------------- |
| Cost                                               | The domain, if you do not have one | Nothing                           |
| The CRM in the browser                             | Yes                                | Yes                               |
| REST API, MCP server, lead forms, inbound webhooks | Yes                                | No. See the notes in path B.      |
| Inbound email                                      | Yes                                | No. Email Routing needs a domain. |

### Path A: your own domain

**1. Put the Worker on your domain.** In the Cloudflare dashboard, open **Workers & Pages**, select the
Worker, then **Settings → Domains & Routes**. Add a custom domain, for example `crm.example.com`. Then
switch off the `workers.dev` address on the same page, so that no address is without Access.

**2. Create the Access application.**

1. Open **Zero Trust → Access controls → Applications**. The first time, Cloudflare asks for a team name
   and for payment details. Select the **Free** plan.
2. Select **Create new application**, then **Self-hosted and private**.
3. Add the public hostname of the CRM: `crm.example.com`, with an empty path.
4. Add a policy with the action **Allow**. Include the people of your team, for example by email address
   or by email domain.
5. Save the application.

Each person who passes this policy can use the CRM. The first person who signs in becomes the admin.

**3. Let API clients reach `/ext/`.** The REST API, the MCP server, lead forms and inbound webhooks are
below `/ext/`. They do not sign in through Access. The Worker checks an API token, a form key or a
signature there. If you do not need these items, do not do this step.

1. Create a second self-hosted application.
2. Use the same hostname, with the path `ext/*`.
3. Add a policy with the action **Bypass** that includes **Everyone**.

Cloudflare uses the more specific path first, so only the addresses below `/ext/` are open. Do not add a
Bypass policy to the first application.

**4. Give the two values to the Worker.**

1. Open the first application, select **Edit**, and copy the **Application Audience (AUD) Tag** from
   **Additional settings**.
2. Find your team name in **Zero Trust → Settings**. Your team domain is
   `https://<team name>.cloudflareaccess.com`.
3. Open **Workers & Pages**, select the Worker, then **Settings → Variables and Secrets**. Add two secrets:

   | Secret               | Value                                      |
   | -------------------- | ------------------------------------------ |
   | `ACCESS_TEAM_DOMAIN` | `https://<team name>.cloudflareaccess.com` |
   | `ACCESS_AUD`         | the AUD tag                                |

4. Open the CRM again. Cloudflare asks you to sign in, and then the CRM opens.

The Worker accepts a team domain only when it ends with `.cloudflareaccess.com`. With any other value,
the Worker shows the setup page.

### Path B: the `workers.dev` address

1. Open **Workers & Pages**, select the Worker, then **Access**.
2. Select **Protect this Worker behind Access**, then **All traffic**.
3. Add a policy for the people of your team and select **Apply Access**. The first time, Cloudflare asks
   for a team name and for payment details. Select the **Free** plan.
4. Do step 4 of path A. The application that Cloudflare made is in **Zero Trust → Access controls →
   Applications**.

This path was tested on 2026-11-22. Know these things:

- Cloudflare can make the team name for you.
- For a short time after you switch Access on, the sign-in page can show the error "Unable to find your
  Access application". Wait some minutes and open the CRM again.
- The switch belongs to the Worker, not to one address. It covers each address of the Worker. That
  includes a custom domain that you add later.
- The switch covers `/ext/` too. Access stops API clients before they reach the Worker. An application
  for `ext/*` needs a hostname in a domain of your account, so a `workers.dev` address cannot have one.

### Open `/ext/` after path B

You need a domain in your Cloudflare account.

1. Open **Workers & Pages**, select the Worker, then **Settings → Domains & Routes**. Add a custom domain,
   for example `crm.example.com`. The switch of path B covers this address at once.
2. Do step 3 of path A with this hostname: one application for the path `ext/*` with a **Bypass** policy.
3. Give API clients the address on the custom domain. The `workers.dev` address keeps `/ext/` closed.

The two secrets do not change. This was tested on 2026-11-23: with no API token, `/ext/api/v1` and
`/ext/mcp` answer with status 401 from the Worker, and each other path goes to the sign-in page.

### Optional variables

| Variable                 | Meaning                                                                                                 |
| ------------------------ | ------------------------------------------------------------------------------------------------------- |
| `ADMIN_EMAILS`           | Addresses that become admins, with commas between them. Without it, the first user becomes the admin.   |
| `IMPORT_DAILY_WRITE_CAP` | Rows that imports can write in one day. Default: `80000`. Use `0` on the paid plan to remove the limit. |

### Sign out

The **Sign out** control in the app opens `/cdn-cgi/access/logout`. Cloudflare Access ends the session
there.

## Set up inbound email (optional)

A member puts the address of the CRM in the Bcc line of an email to a customer, or forwards an email from
a customer to it. The CRM puts the email on the timeline of the person with the same address.

1. The domain must use Cloudflare DNS. Email Routing has no cost.
2. In the Cloudflare dashboard, open **Compute → Email Service → Email Routing** and select the domain.
   Follow the steps that add the DNS records.
3. Open **Routing Rules** and select **Create routing rule**.
4. Enter an address, for example `crm@example.com`. Select the action **Send to a Worker** and select the
   Worker of the CRM.
5. Tell your team the address.

The CRM accepts email only from the address of an active user. It keeps the text, and it keeps no
attachment. The page **Settings → Email** in the app shows the rules.

## Set up the inbox (optional)

Customers write to one or more addresses, for example `support@example.com` and `admin@example.com`.
Each email starts or continues a conversation on the **Inbox** page. A member assigns it, replies and
closes it.

1. Do steps 1 and 2 of "Set up inbound email". The inbox needs the same domain and Email Routing.
2. In **Email Routing → Settings**, switch on **Subaddressing**. Replies of customers go to
   `inbox+<token>@example.com`. Without subaddressing, Email Routing rejects them.
3. For each inbox address, create a routing rule with the action **Send to a Worker** and the Worker of
   the CRM. Use a different address from the logging address.
4. In the app, open **Settings → Email** as an admin. Add each inbox address, without `+`, and mark the
   address that replies come from. Then select **Save**. The CRM accepts at most 10 addresses.

   Instead, you can add one address as the secret `INBOX_ADDRESS`. It applies only while no address is
   saved in the app:

   ```sh
   npx wrangler secret put INBOX_ADDRESS
   ```

   Use the type **Secret**, not **Text**: the next `wrangler deploy` removes text variables that were
   added in the dashboard.

   A reply token works at each inbox address. Remove an address only after its routing rule is gone,
   because customers can still answer to it.

5. Optional: select an email provider, so that members reply from the CRM. Add two more secrets:

   | Provider                 | `MAIL_PROVIDER` | `MAIL_API_KEY`                         | Free plan                       |
   | ------------------------ | --------------- | -------------------------------------- | ------------------------------- |
   | Resend                   | `resend`        | An API key with sending access         | 100 emails a day                |
   | Brevo                    | `brevo`         | An API key from **SMTP & API**         | 300 emails a day                |
   | Cloudflare Email Sending | `cloudflare`    | not used: add the `send_email` binding | none: it needs **Workers Paid** |

   At Resend or Brevo, verify the domain of the address that replies come from. Check that the new DNS records do not
   replace the MX records of Email Routing.
   For Cloudflare, set up the domain for sending in **Email Service**. Then add this to `wrangler.jsonc`
   and deploy:

   ```jsonc
   "send_email": [{ "name": "SEND_EMAIL" }],
   ```

Without a provider, the reply box is a link that opens your mail program. The link puts
`inbox+<token>@…` in Cc, so your reply also comes into the conversation. An answer of the customer comes
back only when the customer uses "Reply all". Your reply counts as yours only when your domain passes DMARC, or
has a DKIM signature; otherwise it shows as a customer message (D-147).

The inbox accepts email from any sender. It accepts 500 emails in one UTC day; set `INBOX_DAILY_CAP` to
change this. Above the limit, the sender gets a bounce. The inbox never sends an automatic reply, and it
drops automatic mail such as out-of-office replies and delivery reports.
**Settings → Email** in the app shows the state of the inbox.

## Lead forms, webhooks, API tokens

An admin sets these up in the app, below **Settings**. Each page shows the address and the secret to use.

- **Lead forms** give you HTML for your website.
- **Webhooks** connect Cal.com and other systems.
- **API tokens** are for each member. See [docs/api-reference.md](docs/api-reference.md) for each REST
  route and each MCP tool.

## Run it on your computer

You need Node 22 or later and pnpm. You do not need a Cloudflare account.

```sh
pnpm install
pnpm dev:setup     # writes .dev.vars with the local sign-in bypass
pnpm db:migrate    # creates the local D1 database
pnpm seed          # optional: demo data
pnpm dev           # builds the web app and starts wrangler dev on http://localhost:8787
```

The local sign-in bypass works only when three things are true: `ENVIRONMENT` is `development`,
`DEV_AUTH_BYPASS` is `true`, and the address is `localhost`. It cannot work on a deployed Worker.

| Command               | What it does                                                 |
| --------------------- | ------------------------------------------------------------ |
| `pnpm check`          | Type check, ESLint, Prettier, API reference check, Vitest    |
| `pnpm e2e`            | Playwright tests against `wrangler dev`                      |
| `pnpm screenshots`    | Screenshots of each main screen into `artifacts/screenshots` |
| `pnpm seed --large`   | Demo data plus 50,000 people, to measure costs               |
| `pnpm seed --dry-run` | Prints what the seed adds, and changes no database           |
| `pnpm docs:api`       | Writes `docs/api-reference.md` again                         |

## What is not verified

The deploy from a terminal was tested on a real Cloudflare account on 2026-11-19: the database, the
migrations, the cron trigger, the `workers.dev` address and the fail-closed setup page. Sign-in through
Cloudflare Access with path B was tested on 2026-11-22. The `ext/*` bypass on a custom domain was tested
on 2026-11-23. Nobody has tested these items yet:

- The deploy button. The Cloudflare documentation is not clear about a D1 binding
  that has no `database_id`. If the button fails there, run `npx wrangler d1 create crm`, put the ID into
  `wrangler.jsonc` as `database_id`, and push.
- Path A with two normal Access applications, and the Sign out control.
- The REST API and the MCP server with a real API token on a deployed Worker.
- Inbound email through real Email Routing, and a real Cal.com webhook.
- The inbox through real Email Routing with subaddressing, and a real send through each provider. Resend
  possibly does not accept the threading headers `In-Reply-To` and `References`.
- The deploy button with a `send_email` binding in `wrangler.jsonc`.
- CPU time. The free plan allows 10 ms for each request. Local `wrangler dev` has no CPU limit.
- The row counts that Cloudflare bills. Local D1 reports the same counters, with the same engine.

If you deploy it, please report what you find.

## More documents

- [docs/architecture.md](docs/architecture.md): how it is built.
- [docs/upgrade.md](docs/upgrade.md): how to update, back up and restore.
- [docs/api-reference.md](docs/api-reference.md): the REST API and the MCP server.
- [docs/free-tier-budget.md](docs/free-tier-budget.md): limits and measured costs.
- [docs/decisions.md](docs/decisions.md): each choice and its reason.

## Licence

MIT. See [LICENSE](LICENSE).
