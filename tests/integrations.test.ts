import { env } from "cloudflare:workers";
import { beforeEach, describe, expect, it } from "vitest";
import { hmacSha256Hex, timingSafeEqual } from "../src/worker/auth/crypto";
import { systemPrincipal } from "../src/worker/auth/principal";
import { createApp } from "../src/worker/http/app";
import type { InboundMail } from "../src/worker/platform/ports";
import { sql } from "../src/worker/platform/sql";
import { forwardedHeader, logInboundEmail } from "../src/worker/services/email";
import { createHook, updateHook } from "../src/worker/services/hooks";
import { captureLead, createLeadForm, resetRateLimits, updateLeadForm } from "../src/worker/services/leads";
import { createPerson, deletePerson, updatePerson } from "../src/worker/services/people";
import { createTag, deleteTag } from "../src/worker/services/tags";
import { getActivity, linkEmail, listTimeline, listUnmatchedEmails } from "../src/worker/services/timeline";
import {
  createWebhook,
  DISABLE_AFTER,
  listWebhooks,
  retryWebhooks,
  RETRY_DELAYS_MIN,
  SIGNATURE_HEADER,
  signPayload,
  testWebhook,
  updateWebhook,
  verifySignature,
} from "../src/worker/services/webhooks";
import { asUser, cost, fakeClock, fakeExecution, fakeHttp, makeUser, testCtx, testDeps } from "./helpers";

beforeEach(() => resetRateLimits());

const count = async (table: string, where = "1 = 1") =>
  (await env.DB.prepare(`SELECT COUNT(*) AS n FROM ${table} WHERE ${where}`).first<{ n: number }>())?.n ?? 0;

describe("webhook signatures", () => {
  it("signs a body and accepts only the same body, secret and time", async () => {
    const now = Date.UTC(2026, 10, 19, 12, 0, 0);
    const body = JSON.stringify({ id: "1", event: "person.created" });
    const header = await signPayload("whsec_test", body, now);
    expect(header).toMatch(/^t=\d+,v1=[0-9a-f]{64}$/);
    expect(header).toBe(`t=${now / 1000},v1=${await hmacSha256Hex("whsec_test", `${now / 1000}.${body}`)}`);
    expect(await verifySignature("whsec_test", header, body, now)).toBe(true);
    expect(await verifySignature("whsec_test", header, body + " ", now)).toBe(false);
    expect(await verifySignature("whsec_other", header, body, now)).toBe(false);
    // A recorded request is not valid later.
    expect(await verifySignature("whsec_test", header, body, now + 301_000)).toBe(false);
    expect(await verifySignature("whsec_test", "v1=abc", body, now)).toBe(false);
    expect(await verifySignature("whsec_test", "", body, now)).toBe(false);
  });

  it("gives the known HMAC-SHA256 value of RFC 4231, test case 2", async () => {
    expect(await hmacSha256Hex("Jefe", "what do ya want for nothing?")).toBe(
      "5bdcc146bf60754e6a042426089575c75a003f089d2739839dec58b964ec3843",
    );
  });

  it("compares strings without an early stop", () => {
    expect(timingSafeEqual("abc", "abc")).toBe(true);
    expect(timingSafeEqual("abd", "abc")).toBe(false);
    expect(timingSafeEqual("ab", "abc")).toBe(false);
    expect(timingSafeEqual("abcd", "abc")).toBe(false);
    expect(timingSafeEqual("", "abc")).toBe(false);
    expect(timingSafeEqual("", "")).toBe(true);
  });
});

describe("outbound webhooks", () => {
  it("lets only an admin manage webhooks and never returns the secret again", async () => {
    const ctx = await testCtx("admin");
    const member = asUser(ctx, await makeUser("member"));
    await expect(createWebhook(member, { url: "https://hooks.example.com/a" })).rejects.toMatchObject({
      code: "forbidden",
    });
    await expect(listWebhooks(member, {})).rejects.toMatchObject({ code: "forbidden" });

    const created = await createWebhook(ctx, { url: "https://hooks.example.com/a" });
    expect(created.secret).toMatch(/^whsec_[A-Za-z0-9_-]{43}$/);
    const listed = await listWebhooks(ctx, {});
    expect(listed.items).toHaveLength(1);
    expect(JSON.stringify(listed)).not.toContain(created.secret);
    expect(await count("activity", "kind = 'audit.webhook_created'")).toBe(1);
  });

  it("accepts only a public HTTPS address", async () => {
    const ctx = await testCtx("admin");
    for (const url of [
      "http://hooks.example.com/a",
      "https://localhost/a",
      "https://127.0.0.1/a",
      "https://10.0.0.5/a",
      "https://192.168.1.1/a",
      "https://[::1]/a",
      "https://user:pass@hooks.example.com/a",
      "ftp://hooks.example.com",
      "not a url",
    ]) {
      await expect(createWebhook(ctx, { url }), url).rejects.toMatchObject({ code: "validation_failed" });
    }
    const dev = await testCtx("admin", testDeps({ env: { ENVIRONMENT: "development" } }));
    await expect(createWebhook(dev, { url: "http://localhost:9000/hook" })).resolves.toBeTruthy();
  });

  it("sends a signed event after a change, and writes nothing when the delivery works", async () => {
    const ctx = await testCtx("admin");
    const hook = await createWebhook(ctx, { url: "https://hooks.example.com/a" });
    const person = await createPerson(ctx, {
      firstName: "Ada",
      lastName: "Lovelace",
      email: "ada@x.example",
    });
    const used = await cost(ctx, () => ctx.runJobs());
    expect(used).toEqual({ read: 1, written: 0 });

    expect(ctx.http.calls).toHaveLength(1);
    const call = ctx.http.calls[0];
    if (!call) throw new Error("no call");
    expect(call.url).toBe("https://hooks.example.com/a");
    const headers = call.init.headers as Record<string, string>;
    const body = call.init.body as string;
    const envelope = JSON.parse(body) as { id: string; event: string; data: { person: { id: string } } };
    expect(envelope.event).toBe("person.created");
    expect(envelope.data.person.id).toBe(person.id);
    expect(headers["X-CRM-Event"]).toBe("person.created");
    expect(headers["X-CRM-Delivery"]).toBe(envelope.id);
    expect(await verifySignature(hook.secret, headers[SIGNATURE_HEADER] ?? "", body, ctx.clock.now())).toBe(
      true,
    );
    expect(call.init.redirect).toBe("manual");
  });

  it("sends only the events that a webhook wants, and nothing to a webhook that is off", async () => {
    const ctx = await testCtx("admin");
    await createWebhook(ctx, { url: "https://hooks.example.com/deleted", events: ["person.deleted"] });
    const off = await createWebhook(ctx, { url: "https://hooks.example.com/off" });
    await updateWebhook(ctx, { id: off.id, active: false });

    const person = await createPerson(ctx, { firstName: "Ada" });
    await updatePerson(ctx, { id: person.id, title: "Engineer" });
    await ctx.runJobs();
    expect(ctx.http.calls).toHaveLength(0);

    await deletePerson(ctx, { id: person.id });
    await ctx.runJobs();
    expect(ctx.http.calls.map((c) => c.url)).toEqual(["https://hooks.example.com/deleted"]);
    expect(JSON.parse(ctx.http.calls[0]?.init.body as string)).toMatchObject({
      event: "person.deleted",
      data: { ids: [person.id] },
    });
  });

  it("keeps a failed delivery and sends it again with a longer wait each time", async () => {
    let status = 500;
    const http = fakeHttp(() => new Response("no", { status }));
    const ctx = await testCtx("admin", { http });
    const hook = await createWebhook(ctx, { url: "https://hooks.example.com/a" });
    // No delivery waits. The cron job reads one row at most and writes nothing.
    expect(await cost(ctx, () => retryWebhooks(ctx))).toEqual({ read: 1, written: 0 });
    await createPerson(ctx, { firstName: "Ada" });
    await ctx.runJobs();
    expect(http.calls).toHaveLength(1);
    expect(await count("webhook_retries")).toBe(1);
    expect((await listWebhooks(ctx, {})).items[0]).toMatchObject({ failureCount: 1, lastError: "HTTP 500" });

    // Nothing is due yet. The cron job reads one index entry and sends nothing.
    expect(await cost(ctx, () => retryWebhooks(ctx))).toEqual({ read: 1, written: 0 });
    expect(http.calls).toHaveLength(1);

    ctx.clock.advance(60_000);
    expect(await retryWebhooks(ctx)).toEqual({ sent: 0, failed: 1, dropped: 0 });
    const retry = await env.DB.prepare("SELECT attempt, nextAt FROM webhook_retries").first<{
      attempt: number;
      nextAt: number;
    }>();
    expect(retry).toEqual({ attempt: 2, nextAt: ctx.clock.now() + 5 * 60_000 });

    // The second try works. The retry row goes away and the error count is clear.
    status = 200;
    ctx.clock.advance(5 * 60_000);
    expect(await retryWebhooks(ctx)).toEqual({ sent: 1, failed: 0, dropped: 0 });
    expect(await count("webhook_retries")).toBe(0);
    expect((await listWebhooks(ctx, {})).items[0]).toMatchObject({ failureCount: 0, lastError: null });

    // Each try has the same body and delivery ID, and a new signature time.
    const bodies = http.calls.map((c) => c.init.body as string);
    expect(new Set(bodies).size).toBe(1);
    const last = http.calls[2];
    const header = (last?.init.headers as Record<string, string>)[SIGNATURE_HEADER] ?? "";
    expect(await verifySignature(hook.secret, header, bodies[0] ?? "", ctx.clock.now())).toBe(true);
  });

  it("drops an event after the last retry and switches a dead webhook off", async () => {
    const http = fakeHttp(() => new Response("no", { status: 503 }));
    const ctx = await testCtx("admin", { http });
    await createWebhook(ctx, { url: "https://hooks.example.com/a" });
    await createPerson(ctx, { firstName: "Ada" });
    await ctx.runJobs();
    for (const minutes of RETRY_DELAYS_MIN) {
      ctx.clock.advance(minutes * 60_000);
      await retryWebhooks(ctx);
    }
    expect(http.calls).toHaveLength(1 + RETRY_DELAYS_MIN.length);
    expect(await count("webhook_retries")).toBe(0);

    await env.DB.prepare("UPDATE webhooks_out SET failureCount = ?")
      .bind(DISABLE_AFTER - 1)
      .run();
    await createPerson(ctx, { firstName: "Grace" });
    await ctx.runJobs();
    expect((await listWebhooks(ctx, {})).items[0]).toMatchObject({
      active: false,
      failureCount: DISABLE_AFTER,
    });
    // The retry of a webhook that is off is removed without a request.
    const before = http.calls.length;
    ctx.clock.advance(60_000);
    expect(await retryWebhooks(ctx)).toEqual({ sent: 0, failed: 0, dropped: 1 });
    expect(http.calls).toHaveLength(before);
    expect(await count("webhook_retries")).toBe(0);
  });

  it("sends a test delivery and reports the result", async () => {
    let fail = false;
    const http = fakeHttp(() => (fail ? new Response("", { status: 404 }) : new Response("ok")));
    const ctx = await testCtx("admin", { http });
    const hook = await createWebhook(ctx, { url: "https://hooks.example.com/a" });
    expect(await testWebhook(ctx, { id: hook.id })).toEqual({ ok: true, error: null });
    expect(JSON.parse(http.calls[0]?.init.body as string)).toMatchObject({ event: "ping" });
    fail = true;
    expect(await testWebhook(ctx, { id: hook.id })).toEqual({ ok: false, error: "HTTP 404" });
    expect(await count("webhook_retries")).toBe(0);
  });
});

describe("lead capture", () => {
  async function setup() {
    const admin = await testCtx("admin");
    const owner = await makeUser("member");
    const tag = await createTag(admin, { name: "Website" });
    const form = await createLeadForm(admin, { name: "Contact page", ownerId: owner.id, tagIds: [tag.id] });
    const ctx = await testCtx(systemPrincipal("lead-form"));
    return { admin, owner, tag, form, ctx };
  }
  const lead = (key: string, extra: Record<string, unknown> = {}) => ({
    key,
    name: "Grace Hopper",
    email: "Grace@Navy.example",
    company: "US Navy",
    message: "Please call me.",
    ...extra,
  });

  it("stores only a hash of the form key", async () => {
    const { form } = await setup();
    expect(form.key).toMatch(/^lf_/);
    const row = await env.DB.prepare("SELECT keyHash FROM lead_forms").first<{ keyHash: string }>();
    expect(row?.keyHash).toMatch(/^[0-9a-f]{64}$/);
    expect(row?.keyHash).not.toContain(form.key);
  });

  it("creates a person with the owner and the tags of the form, and a note", async () => {
    const { admin, owner, tag, form, ctx } = await setup();
    expect(await captureLead(ctx, { formId: form.id, sender: "1.1.1.1", fields: lead(form.key) })).toEqual({
      ok: true,
    });
    const person = await env.DB.prepare("SELECT * FROM people").first();
    expect(person).toMatchObject({
      firstName: "Grace",
      lastName: "Hopper",
      email: "grace@navy.example",
      ownerId: owner.id,
      tagIds: JSON.stringify([tag.id]),
    });
    const timeline = await listTimeline(admin, { entity: "person", id: person?.id as string });
    const note = timeline.items.find((item) => item.kind === "note");
    expect(note).toMatchObject({ title: "Lead form: Contact page", actorId: null });
    expect(note?.body).toBe("Please call me.\n\nCompany: US Navy");
    expect(ctx.queued.map((job) => (job.payload as { event: string }).event)).toEqual([
      "person.created",
      "lead.captured",
    ]);
    expect(JSON.stringify(ctx.queued)).not.toContain(form.key);
  });

  it("adds a note to a known person and changes none of the fields", async () => {
    const { admin, form, ctx } = await setup();
    const known = await createPerson(admin, {
      firstName: "Grace",
      lastName: "H.",
      email: "grace@navy.example",
    });
    await captureLead(ctx, { formId: form.id, sender: "1.1.1.1", fields: lead(form.key, { phone: "555" }) });
    expect(await count("people")).toBe(1);
    const row = await env.DB.prepare("SELECT lastName, phone, tagIds FROM people").first();
    expect(row).toEqual({ lastName: "H.", phone: null, tagIds: "[]" });
    const timeline = await listTimeline(admin, { entity: "person", id: known.id });
    expect(timeline.items[0]?.body).toContain("Phone: 555");
    expect(timeline.items[0]?.body).toContain("Name: Grace Hopper");
  });

  it("gives the same answer for a wrong key, an unknown form and a form that is off", async () => {
    const { admin, form, ctx } = await setup();
    const other = "0193a5e2-0000-7000-8000-000000000000";
    await expect(
      captureLead(ctx, { formId: form.id, sender: "a", fields: lead("lf_wrong") }),
    ).rejects.toMatchObject({ code: "not_found" });
    await expect(
      captureLead(ctx, { formId: other, sender: "b", fields: lead(form.key) }),
    ).rejects.toMatchObject({ code: "not_found" });
    await updateLeadForm(admin, { id: form.id, active: false });
    await expect(
      captureLead(ctx, { formId: form.id, sender: "c", fields: lead(form.key) }),
    ).rejects.toMatchObject({ code: "not_found" });
    expect(await count("people")).toBe(0);
  });

  it("checks the input and needs an email address", async () => {
    const { form, ctx } = await setup();
    await expect(
      captureLead(ctx, { formId: form.id, sender: "a", fields: lead(form.key, { email: "not an address" }) }),
    ).rejects.toMatchObject({ code: "validation_failed" });
    await expect(
      captureLead(ctx, { formId: form.id, sender: "b", fields: { key: form.key, name: "No Mail" } }),
    ).rejects.toMatchObject({ code: "validation_failed" });
    await expect(
      captureLead(ctx, {
        formId: form.id,
        sender: "c",
        fields: lead(form.key, { message: "x".repeat(5001) }),
      }),
    ).rejects.toMatchObject({ code: "validation_failed" });
    expect(await count("people")).toBe(0);
  });

  it("accepts a filled trap field and writes nothing", async () => {
    const { form, ctx } = await setup();
    const used = await cost(ctx, () =>
      captureLead(ctx, { formId: form.id, sender: "a", fields: lead(form.key, { website: "spam.example" }) }),
    );
    expect(used).toEqual({ read: 0, written: 0 });
    expect(await count("people")).toBe(0);
  });

  it("stops one sender after 5 requests in one minute", async () => {
    const { form, ctx } = await setup();
    const send = (i: number, sender = "9.9.9.9") =>
      captureLead(ctx, { formId: form.id, sender, fields: lead(form.key, { email: `p${i}@x.example` }) });
    for (let i = 0; i < 5; i++) await send(i);
    const before = { ...ctx.db.meter };
    await expect(send(6)).rejects.toMatchObject({ code: "rate_limited", status: 429 });
    expect(ctx.db.meter).toEqual(before);
    await expect(send(7, "8.8.8.8")).resolves.toEqual({ ok: true });
    ctx.clock.advance(61_000);
    await expect(send(8)).resolves.toEqual({ ok: true });
  });

  it("stops a form at its daily limit and starts again on the next UTC day", async () => {
    const { admin, form, ctx } = await setup();
    await updateLeadForm(admin, { id: form.id, dailyCap: 2 });
    const send = (i: number) =>
      captureLead(ctx, {
        formId: form.id,
        sender: `ip${i}`,
        fields: lead(form.key, { email: `p${i}@x.example` }),
      });
    await send(1);
    await send(2);
    await expect(send(3)).rejects.toMatchObject({ code: "rate_limited", status: 429 });
    expect(await count("people")).toBe(2);
    ctx.clock.advance(24 * 3_600_000);
    await expect(send(4)).resolves.toEqual({ ok: true });
    expect(await count("people")).toBe(3);
  });

  it("works after a tag of the form is deleted", async () => {
    const { admin, tag, form, ctx } = await setup();
    await deleteTag(admin, { id: tag.id });
    await captureLead(ctx, { formId: form.id, sender: "a", fields: lead(form.key) });
    expect(await env.DB.prepare("SELECT tagIds FROM people").first()).toEqual({ tagIds: "[]" });
  });

  it("costs a small, known number of rows", async () => {
    const { form, ctx } = await setup();
    const used = await cost(ctx, () =>
      captureLead(ctx, { formId: form.id, sender: "a", fields: lead(form.key) }),
    );
    // Measured on 2026-11-19: 13 rows read and 13 rows written with one tag. The table size has no effect.
    expect(used.written).toBeLessThanOrEqual(16);
    expect(used.read).toBeLessThanOrEqual(16);
  });
});

describe("inbound webhooks", () => {
  const clock = fakeClock();
  async function setup(adapter: "calcom" | "generic" = "calcom") {
    const admin = await testCtx("admin");
    const hook = await createHook(admin, { adapter, name: "Bookings" });
    const app = createApp(testDeps({ clock }));
    const post = async (body: unknown, opts: { signature?: string; header?: string; id?: string } = {}) => {
      const raw = typeof body === "string" ? body : JSON.stringify(body);
      const header = opts.header ?? (adapter === "calcom" ? "X-Cal-Signature-256" : "X-Signature-256");
      const execution = fakeExecution();
      const res = await app.fetch(
        new Request(`https://crm.example.com/ext/hooks/${adapter}/${opts.id ?? hook.id}`, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            [header]: opts.signature ?? (await hmacSha256Hex(hook.secret, raw)),
          },
          body: raw,
        }),
        env,
        execution,
      );
      await execution.settle();
      return { status: res.status, body: await res.json<{ result?: string; error?: { code: string } }>() };
    };
    return { admin, hook, post };
  }

  const booking = (extra: Record<string, unknown> = {}) => ({
    triggerEvent: "BOOKING_CREATED",
    createdAt: "2026-11-19T10:00:00.000Z",
    payload: {
      title: "Strategy Session between Ada and Guest",
      startTime: "2026-11-24T15:00:00Z",
      endTime: "2026-11-24T15:30:00Z",
      additionalNotes: "Please send the agenda.",
      organizer: { id: 1, name: "Ada Admin", email: "nobody@example.com", timeZone: "UTC" },
      attendees: [{ email: "Guest@Example.com", name: "Guest User", timeZone: "UTC" }],
      location: "https://meet.example.com/room",
      uid: "booking-1",
      attendeeIcsContent: "BEGIN:VCALENDAR\nEND:VCALENDAR",
      ...extra,
    },
  });

  it("refuses a request without a valid signature before it reads the body", async () => {
    const { hook, post } = await setup();
    expect((await post(booking(), { signature: "" })).status).toBe(401);
    expect((await post(booking(), { signature: "0".repeat(64) })).status).toBe(401);
    // A signature of another body.
    const other = await hmacSha256Hex(hook.secret, "{}");
    expect((await post(booking(), { signature: other })).status).toBe(401);
    // A valid signature with a body that is not JSON.
    expect((await post("not json")).status).toBe(400);
    expect(await count("people")).toBe(0);
    expect(await count("activity", "kind = 'meeting'")).toBe(0);
  });

  it("answers 404 for an unknown address, a wrong adapter and an address that is off", async () => {
    const { admin, hook, post } = await setup();
    expect((await post(booking(), { id: "0193a5e2-0000-7000-8000-000000000000" })).status).toBe(404);
    expect((await post(booking(), { id: "abc" })).status).toBe(404);
    await updateHook(admin, { id: hook.id, active: false });
    expect((await post(booking())).status).toBe(404);

    const generic = await setup("generic");
    const res = await createApp(testDeps()).fetch(
      new Request(`https://crm.example.com/ext/hooks/calcom/${generic.hook.id}`, {
        method: "POST",
        body: "{}",
      }),
      env,
      fakeExecution(),
    );
    expect(res.status).toBe(404);
  });

  it("Cal.com: a new booking creates the person and a meeting on the timeline", async () => {
    const { admin, post } = await setup();
    expect(await post(booking())).toEqual({ status: 200, body: { ok: true, result: "meeting_created" } });
    const person = await env.DB.prepare("SELECT id, firstName, lastName, email FROM people").first<{
      id: string;
    }>();
    expect(person).toMatchObject({ firstName: "Guest", lastName: "User", email: "guest@example.com" });
    const timeline = await listTimeline(admin, { entity: "person", id: person?.id ?? "" });
    const meeting = timeline.items.find((item) => item.kind === "meeting");
    expect(meeting).toMatchObject({
      title: "Strategy Session between Ada and Guest",
      body: "Please send the agenda.",
      occurredAt: Date.parse("2026-11-24T15:00:00Z"),
      actorId: null,
      data: {
        source: "cal.com",
        status: "booked",
        durationMin: 30,
        location: "https://meet.example.com/room",
      },
    });

    // Cal.com sends the event again when it gets no answer.
    expect((await post(booking())).body.result).toBe("duplicate");
    expect(await count("activity", "kind = 'meeting'")).toBe(1);
    expect(await count("people")).toBe(1);
  });

  it("Cal.com: the organizer becomes the author and the owner when the organizer is a user", async () => {
    const { admin, post } = await setup();
    const user = admin.principal.kind === "user" ? admin.principal.user : null;
    await post(booking({ organizer: { email: user?.email.toUpperCase(), name: "Ada" } }));
    expect(await env.DB.prepare("SELECT ownerId FROM people").first()).toEqual({ ownerId: user?.id });
    expect(await env.DB.prepare("SELECT actorId FROM activity WHERE kind = 'meeting'").first()).toEqual({
      actorId: user?.id,
    });
  });

  it("Cal.com: a new time moves the meeting, and a cancellation marks it", async () => {
    const { post } = await setup();
    await post(booking());
    const moved = await post({
      ...booking({
        uid: "booking-2",
        rescheduleUid: "booking-1",
        startTime: "2026-11-25T09:00:00Z",
        endTime: "2026-11-25T09:45:00Z",
      }),
      triggerEvent: "BOOKING_RESCHEDULED",
    });
    expect(moved.body.result).toBe("meeting_rescheduled");
    expect(await count("activity", "kind = 'meeting'")).toBe(1);
    const row = await env.DB.prepare(
      "SELECT occurredAt, externalId, data FROM activity WHERE kind = 'meeting'",
    ).first<{ occurredAt: number; externalId: string; data: string }>();
    expect(row?.occurredAt).toBe(Date.parse("2026-11-25T09:00:00Z"));
    expect(row?.externalId).toBe("cal:booking-2");
    expect(JSON.parse(row?.data ?? "{}")).toMatchObject({
      durationMin: 45,
      rescheduledFrom: Date.parse("2026-11-24T15:00:00Z"),
    });

    const cancelled = await post({
      triggerEvent: "BOOKING_CANCELLED",
      payload: { uid: "booking-2", cancellationReason: "I am no longer able to attend." },
    });
    expect(cancelled.body.result).toBe("meeting_cancelled");
    const after = await env.DB.prepare("SELECT data FROM activity WHERE kind = 'meeting'").first<{
      data: string;
    }>();
    expect(JSON.parse(after?.data ?? "{}")).toMatchObject({
      status: "cancelled",
      cancellationReason: "I am no longer able to attend.",
      durationMin: 45,
    });
  });

  it("Cal.com: other events and a cancellation of an unknown booking change nothing", async () => {
    const { post } = await setup();
    expect((await post({ triggerEvent: "PING", createdAt: "x", payload: {} })).body.result).toBe("ignored");
    expect((await post({ ...booking(), triggerEvent: "MEETING_ENDED" })).body.result).toBe("ignored");
    expect((await post({ triggerEvent: "BOOKING_CANCELLED", payload: { uid: "unknown" } })).body.result).toBe(
      "ignored",
    );
    expect((await post(booking({ startTime: "soon" }))).status).toBe(400);
    expect((await post({ payload: {} })).status).toBe(422);
    expect(await count("people")).toBe(0);
  });

  it("generic: finds or creates a person and adds a note one time for each external ID", async () => {
    const { admin, post } = await setup("generic");
    const event = { email: "lin@example.com", name: "Lin Chen", subject: "Trial started", note: "Plan: Team", externalId: "evt-1" }; // prettier-ignore
    expect((await post(event)).body.result).toBe("note_created");
    expect((await post(event)).body.result).toBe("duplicate");
    expect(
      (await post({ ...event, externalId: "evt-2" }, { header: "X-Hub-Signature-256" })).body.result,
    ).toBe("note_created");
    expect((await post({ email: "lin@example.com" })).body.result).toBe("person_found");
    expect((await post({ name: "No address" })).status).toBe(422);
    const person = await env.DB.prepare("SELECT id FROM people").first<{ id: string }>();
    const timeline = await listTimeline(admin, { entity: "person", id: person?.id ?? "" });
    expect(timeline.items.filter((item) => item.kind === "note")).toHaveLength(2);
    expect(timeline.items[0]).toMatchObject({ title: "Trial started", body: "Plan: Team" });
    expect(await count("people")).toBe(1);
  });

  it("generic: accepts the signature with the prefix sha256=", async () => {
    const { hook, post } = await setup("generic");
    const raw = JSON.stringify({ email: "lin@example.com" });
    const signature = "sha256=" + (await hmacSha256Hex(hook.secret, raw));
    expect((await post(raw, { signature })).body.result).toBe("person_created");
  });
});

describe("lead capture over HTTP", () => {
  it("accepts JSON and form fields, sets the CORS header and needs no sign-in", async () => {
    const admin = await testCtx("admin");
    const form = await createLeadForm(admin, { name: "Contact" });
    const app = createApp(testDeps());
    const url = `https://crm.example.com/ext/lead/${form.id}`;

    const json = await app.fetch(
      new Request(url, {
        method: "POST",
        headers: { "Content-Type": "application/json", Origin: "https://www.customer-site.example" },
        body: JSON.stringify({ key: form.key, email: "a@x.example", name: "A" }),
      }),
      env,
      fakeExecution(),
    );
    expect(json.status).toBe(200);
    expect(json.headers.get("Access-Control-Allow-Origin")).toBe("*");
    expect(await json.json()).toEqual({ ok: true });

    const html = await app.fetch(
      new Request(`${url}?key=${form.key}`, {
        method: "POST",
        headers: { "Content-Type": "application/x-www-form-urlencoded", Accept: "text/html" },
        body: new URLSearchParams({ email: "b@x.example", name: "B Person", message: "Hello" }).toString(),
      }),
      env,
      fakeExecution(),
    );
    expect(html.status).toBe(200);
    expect(await html.text()).toContain("Thank you");
    expect(await count("people")).toBe(2);

    const preflight = await app.fetch(new Request(url, { method: "OPTIONS" }), env, fakeExecution());
    expect(preflight.status).toBe(204);
    expect(preflight.headers.get("Access-Control-Allow-Methods")).toBe("POST");

    const wrong = await app.fetch(
      new Request(url, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ key: "lf_wrong", email: "c@x.example" }),
      }),
      env,
      fakeExecution(),
    );
    expect(wrong.status).toBe(404);
    expect(wrong.headers.get("Access-Control-Allow-Origin")).toBe("*");

    const large = await app.fetch(
      new Request(url, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ key: form.key, email: "d@x.example", message: "x".repeat(20_000) }),
      }),
      env,
      fakeExecution(),
    );
    expect(large.status).toBe(413);
    expect(await count("people")).toBe(2);
  });
});

describe("email logging", () => {
  const CRM = "crm@inbound.example.com";

  function mail(raw: string, to = CRM): InboundMail & { rejected: string | null } {
    const text = raw.trim().replace(/\r?\n/g, "\r\n");
    const bytes = new TextEncoder().encode(text);
    const headers = new Headers();
    for (const line of (text.split("\r\n\r\n")[0] ?? "").split("\r\n")) {
      const at = line.indexOf(":");
      if (at > 0 && !/^\s/.test(line)) headers.set(line.slice(0, at), line.slice(at + 1).trim());
    }
    return {
      from: "bounce@mail.example",
      to,
      headers,
      raw: new Blob([bytes]).stream() as ReadableStream<Uint8Array>,
      rawSize: bytes.length,
      rejected: null,
      reject(reason) {
        this.rejected = reason;
      },
    };
  }

  async function setup() {
    const admin = await testCtx("admin");
    const user = admin.principal.kind === "user" ? admin.principal.user : null;
    if (!user) throw new Error("no user");
    const ctx = await testCtx(systemPrincipal("email"));
    const grace = await createPerson(admin, {
      firstName: "Grace",
      lastName: "Hopper",
      email: "grace@navy.example",
    });
    return { admin, user, ctx, grace };
  }

  const bcc = (from: string, extra = "") => `
From: Ada Admin <${from}>
To: "Hopper, Grace" <Grace@Navy.example>, Unknown Person <unknown@x.example>
Cc: ${CRM}
Subject: Proposal for the new compiler
Date: Wed, 18 Nov 2026 09:30:00 -0500
Message-ID: <msg-1@mail.example>
${extra}Content-Type: text/plain; charset=utf-8

Hi Grace,

Here is the proposal.
`;

  it("rejects email from an address that is not an active user, before it reads the message", async () => {
    const { ctx, admin, user } = await setup();
    const stranger = mail(bcc("stranger@evil.example"));
    const used = await cost(ctx, async () => {
      expect(await logInboundEmail(ctx, stranger)).toMatchObject({ status: "rejected" });
    });
    expect(used).toEqual({ read: 0, written: 0 });
    expect(stranger.rejected).toContain("only from users");
    expect(stranger.raw.locked).toBe(false);

    await env.DB.prepare("UPDATE users SET status = 'disabled' WHERE id = ?").bind(user.id).run();
    const disabled = mail(bcc(user.email));
    expect(await logInboundEmail(ctx, disabled)).toMatchObject({ status: "rejected" });
    expect(await logInboundEmail(ctx, mail("Subject: no sender\n\nHello"))).toMatchObject({
      status: "rejected",
    });
    expect(await count("activity", "kind = 'email'")).toBe(0);
    expect(admin).toBeTruthy();
  });

  it("puts a copied email on the timeline of the recipient who is a person", async () => {
    const { ctx, admin, user, grace } = await setup();
    const message = mail(bcc(user.email.toUpperCase()));
    const outcome = await logInboundEmail(ctx, message);
    expect(outcome.status).toBe("logged");
    expect(message.rejected).toBeNull();

    const timeline = await listTimeline(admin, { entity: "person", id: grace.id });
    const email = timeline.items.find((item) => item.kind === "email");
    expect(email).toMatchObject({
      title: "Proposal for the new compiler",
      body: "Hi Grace,\n\nHere is the proposal.",
      actorId: user.id,
      occurredAt: Date.parse("2026-11-18T14:30:00Z"),
      data: {
        direction: "out",
        from: { name: user.name, email: user.email },
        to: [
          { name: "Hopper, Grace", email: "grace@navy.example" },
          { name: "Unknown Person", email: "unknown@x.example" },
        ],
        messageId: "msg-1@mail.example",
      },
    });
    // The message has no HTML part, so no HTML is stored.
    expect(email?.data).not.toHaveProperty("html");
    expect(email?.data).not.toHaveProperty("hasHtml");
    expect(ctx.queued.map((job) => (job.payload as { event: string }).event)).toEqual(["activity.created"]);

    // The mail server sends the same message again.
    expect(await logInboundEmail(ctx, mail(bcc(user.email)))).toEqual({ status: "duplicate" });
    expect(await count("activity", "kind = 'email'")).toBe(1);
  });

  it("puts one email on the timeline of each recipient who is a person, also by an extra address", async () => {
    const { ctx, admin, user, grace } = await setup();
    const lin = await createPerson(admin, { firstName: "Lin", email: "lin@x.example" });
    await env.DB.prepare("INSERT INTO person_emails (personId, email) VALUES (?, ?)")
      .bind(lin.id, "unknown@x.example")
      .run();
    const outcome = await logInboundEmail(ctx, mail(bcc(user.email)));
    expect(outcome).toMatchObject({ status: "logged" });
    expect(outcome.status === "logged" && outcome.activityIds).toHaveLength(2);
    for (const person of [grace, lin]) {
      const timeline = await listTimeline(admin, { entity: "person", id: person.id });
      expect(timeline.items.filter((item) => item.kind === "email")).toHaveLength(1);
    }
    expect(await logInboundEmail(ctx, mail(bcc(user.email)))).toEqual({ status: "duplicate" });
  });

  it("puts a forwarded email on the timeline of the first sender", async () => {
    const { ctx, admin, user, grace } = await setup();
    const outcome = await logInboundEmail(
      ctx,
      mail(`
From: ${user.email}
To: ${CRM}
Subject: Fwd: Question about the invoice
Date: Wed, 18 Nov 2026 16:00:00 +0000
Message-ID: <fwd-1@mail.example>
Content-Type: text/plain; charset=utf-8

FYI

---------- Forwarded message ---------
From: Grace Hopper <grace@navy.example>
Date: Tue, Nov 17, 2026 at 3:04 PM
Subject: Question about the invoice
To: Ada Admin <${user.email}>

Can you send the invoice again?
`),
    );
    expect(outcome.status).toBe("logged");
    const timeline = await listTimeline(admin, { entity: "person", id: grace.id });
    expect(timeline.items.find((item) => item.kind === "email")).toMatchObject({
      title: "Question about the invoice",
      actorId: user.id,
      data: {
        direction: "in",
        forwarded: true,
        from: { name: "Grace Hopper", email: "grace@navy.example" },
        to: [{ name: user.name, email: user.email }],
      },
    });
  });

  it("reads the header block of a forward from different mail programs", () => {
    expect(
      forwardedHeader(
        "Begin forwarded message:\n\n> From: Lin Chen <lin@x.example>\n> Subject: Hi\n> To: a@b.example, C <c@d.example>\n",
      ),
    ).toEqual({
      from: { name: "Lin Chen", email: "lin@x.example" },
      to: [
        { name: "", email: "a@b.example" },
        { name: "C", email: "c@d.example" },
      ],
    });
    expect(
      forwardedHeader(
        "-----Original Message-----\nFrom: Lin Chen [mailto:Lin@X.example]\nSent: Monday\nTo: Ada\n",
      ),
    ).toEqual({ from: { name: "Lin Chen", email: "lin@x.example" }, to: [] });
    expect(forwardedHeader("________________________________\n*From:* lin@x.example\n")?.from.email).toBe(
      "lin@x.example",
    );
    expect(forwardedHeader("Hello,\n\nno header here.")).toBeNull();
    expect(forwardedHeader("-----Original Message-----\nFrom: Lin Chen\nSent: Monday\n")).toBeNull();
  });

  it("keeps an email that matches no person in the list of unmatched email, and a user links it", async () => {
    const { ctx, admin, user, grace } = await setup();
    const outcome = await logInboundEmail(
      ctx,
      mail(`
From: ${user.email}
To: new.contact@x.example
Bcc: ${CRM}
Subject: Nice to meet you
Message-ID: <msg-2@mail.example>

Hello!
`),
    );
    expect(outcome.status).toBe("unmatched");
    expect(ctx.queued).toHaveLength(0);
    const list = await listUnmatchedEmails(admin, {});
    expect(list.items).toHaveLength(1);
    expect(list.items[0]).toMatchObject({ title: "Nice to meet you", personId: null });
    // The date header is missing, so the time is the time of arrival.
    expect(list.items[0]?.occurredAt).toBe(ctx.clock.now());

    const readOnly = asUser(admin, user, "read");
    const id = list.items[0]?.id ?? "";
    await expect(linkEmail(readOnly, { id, personId: grace.id })).rejects.toMatchObject({
      code: "forbidden",
    });
    const linked = await linkEmail(admin, { id, personId: grace.id });
    expect(linked.personId).toBe(grace.id);
    expect((await listUnmatchedEmails(admin, {})).items).toHaveLength(0);
    await expect(linkEmail(admin, { id, personId: grace.id })).rejects.toMatchObject({ code: "not_found" });
  });

  it("stores the HTML of an email, leaves it out of lists, and never changes it on the server", async () => {
    const { ctx, admin, user, grace } = await setup();
    const html =
      '<p onclick="alert(1)">Hi <b>Grace</b></p><script>alert(2)</script><img src="https://t.example/p.gif">';
    await logInboundEmail(
      ctx,
      mail(`
From: ${user.email}
To: grace@navy.example
Subject: With formatting
Message-ID: <msg-3@mail.example>
MIME-Version: 1.0
Content-Type: multipart/mixed; boundary="mix"

--mix
Content-Type: multipart/alternative; boundary="alt"

--alt
Content-Type: text/plain; charset=utf-8

Hi Grace
--alt
Content-Type: text/html; charset=utf-8

${html}
--alt--
--mix
Content-Type: application/pdf; name="offer.pdf"
Content-Disposition: attachment; filename="offer.pdf"
Content-Transfer-Encoding: base64

JVBERi0xLjQK
--mix--
`),
    );
    const timeline = await listTimeline(admin, { entity: "person", id: grace.id });
    const item = timeline.items.find((entry) => entry.kind === "email");
    expect(item?.body).toBe("Hi Grace");
    expect(item?.data).toMatchObject({
      hasHtml: true,
      attachments: [{ name: "offer.pdf", type: "application/pdf" }],
    });
    expect(item?.data).not.toHaveProperty("html");
    // The full entry has the HTML as it came. Only the browser component <SanitizedHtml> renders it.
    const full = await getActivity(admin, { id: item?.id ?? "" });
    expect((full.data?.html as string).trim()).toBe(html);
    // No attachment content is stored.
    expect(JSON.stringify(full)).not.toContain("JVBERi0x");
  });

  it("reads only the start of a large message", async () => {
    const { ctx, admin, user, grace } = await setup();
    const big = "A long line of text for the size test.\n".repeat(12_000);
    const message = mail(`
From: ${user.email}
To: grace@navy.example
Subject: Large
Message-ID: <msg-4@mail.example>
Content-Type: text/plain; charset=utf-8

${big}`);
    expect(message.rawSize).toBeGreaterThan(256 * 1024);
    expect(await logInboundEmail(ctx, message)).toMatchObject({ status: "logged" });
    const timeline = await listTimeline(admin, { entity: "person", id: grace.id });
    const item = timeline.items.find((entry) => entry.kind === "email");
    expect(item?.data).toMatchObject({ truncated: true });
    const stored = await env.DB.prepare("SELECT length(body) AS n FROM activity WHERE kind = 'email'").first<{
      n: number;
    }>();
    expect(stored?.n).toBe(20_000);
  });

  it("costs a small, known number of rows", async () => {
    const { ctx, user } = await setup();
    const used = await cost(ctx, () => logInboundEmail(ctx, mail(bcc(user.email))));
    // Measured on 2026-11-19 with 3,000 people: 22 rows read and 10 written for two matched people.
    expect(used.read).toBeLessThanOrEqual(20);
    expect(used.written).toBeLessThanOrEqual(6);
  });
});

describe("events from other changes", () => {
  it("has the timeline row of the people module in the queue for each change", async () => {
    const ctx = await testCtx("admin");
    const person = await createPerson(ctx, { firstName: "Ada" });
    await updatePerson(ctx, { id: person.id, title: "Engineer" });
    await updatePerson(ctx, { id: person.id, title: "Engineer" });
    await deletePerson(ctx, { id: person.id });
    expect(ctx.queued.map((job) => (job.payload as { event: string }).event)).toEqual([
      "person.created",
      "person.updated",
      "person.deleted",
    ]);
    expect(await count("activity", sql`1`.text)).toBeGreaterThan(0);
  });
});
