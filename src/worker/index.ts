import type { Hono } from "hono";
import { systemPrincipal } from "./auth/principal";
import { depsFromEnv, makeCtx, type Deps } from "./deps";
import type { AppEnv } from "./env";
import { createApp, type HonoEnv } from "./http/app";
import { inboundMail } from "./platform/cloudflare";
import { logInboundEmail } from "./services/email";
import { inboxRecipient, receiveInboxEmail } from "./services/inbox";
import { loadInbox } from "./services/inbox-addresses";
import { rollupStats } from "./services/stats";
import { retryWebhooks } from "./services/webhooks";

// One app per isolate. The configuration comes from the environment, which does not change in an isolate.
let cached: { env: AppEnv; deps: Deps; app: Hono<HonoEnv> } | undefined;

function instance(env: AppEnv) {
  if (!cached || cached.env !== env) {
    const deps = depsFromEnv(env);
    cached = { env, deps, app: createApp(deps) };
  }
  return cached;
}

export default {
  fetch(request, env, ctx) {
    return instance(env).app.fetch(request, env, ctx);
  },
  /**
   * The cron job. It keeps the dashboard numbers current and sends the webhook deliveries that failed
   * before. It reads three rows when no work waits.
   */
  async scheduled(_event, env, ctx) {
    const { deps } = instance(env);
    // Fail closed: an app without Access does not open the database.
    if (!deps.config.access && !deps.config.devBypass) return;
    const cron = makeCtx(deps, systemPrincipal("cron"), ctx);
    await rollupStats(cron);
    await retryWebhooks(cron);
  },
  /**
   * Inbound email from Cloudflare Email Routing. Mail to the inbox address goes to the shared inbox
   * (src/worker/services/inbox.ts). Mail to any other address is email logging (src/worker/services/email.ts).
   */
  async email(message, env, ctx) {
    const { deps } = instance(env);
    // Fail closed: an app without Access does not open the database and keeps no email.
    if (!deps.config.access && !deps.config.devBypass) {
      message.setReject("This address does not accept email yet");
      return;
    }
    const mail = inboundMail(message);
    const emailCtx = makeCtx(deps, systemPrincipal("email"), ctx);
    const settings = await loadInbox(emailCtx);
    const inbox = inboxRecipient(settings.addresses, mail.to);
    const outcome = inbox
      ? await receiveInboxEmail(emailCtx, mail, inbox.token, settings)
      : await logInboundEmail(emailCtx, mail);
    console.log(inbox ? "inbox email" : "inbound email", outcome.status);
  },
} satisfies ExportedHandler<AppEnv>;
