import type { EmailAddress } from "../../shared/types";
import type { Sql } from "./sql";

/**
 * Ports: the small interfaces between the business logic and the platform.
 * Only `cloudflare.ts` implements them with Cloudflare bindings. `mail.ts` implements `MailSender` for
 * email providers outside Cloudflare.
 */

/** Counts of rows that the database read and wrote since this object was made. */
export interface Meter {
  rowsRead: number;
  rowsWritten: number;
  queries: number;
}

export interface RunResult {
  /** Number of rows that the statement changed. */
  changes: number;
}

export interface Database {
  /** Runs one statement and returns all rows. */
  all<T = Record<string, unknown>>(query: Sql): Promise<T[]>;
  /** Runs one statement and returns the first row, or null. */
  first<T = Record<string, unknown>>(query: Sql): Promise<T | null>;
  /** Runs one statement that returns no rows. */
  run(query: Sql): Promise<RunResult>;
  /**
   * Runs many statements in one transaction and one round trip. If one statement fails, the database
   * applies none of them. The result has one array of rows per statement.
   */
  batch(queries: readonly Sql[]): Promise<{ rows: Record<string, unknown>[]; changes: number }[]>;
  readonly meter: Meter;
}

export interface Job {
  type: string;
  payload: unknown;
}

/** Work that must not delay the response. v1 runs jobs after the response with `waitUntil`. */
export interface JobQueue {
  enqueue(job: Job): void;
}

/** An inbound email, without the Cloudflare types. */
export interface InboundMail {
  /** Envelope sender. */
  from: string;
  /** Envelope recipient. */
  to: string;
  headers: Headers;
  /** The raw RFC 5322 message. */
  raw: ReadableStream<Uint8Array>;
  rawSize: number;
  /** Tells the sending server that the message was rejected. */
  reject(reason: string): void;
}

export interface StoredFile {
  body: ReadableStream<Uint8Array>;
  size: number;
  contentType: string;
}

/** File storage. v1 ships only the disabled implementation. See docs/decisions.md D-06. */
export interface Files {
  readonly enabled: boolean;
  put(key: string, body: ReadableStream<Uint8Array> | ArrayBuffer, contentType: string): Promise<void>;
  get(key: string): Promise<StoredFile | null>;
  delete(key: string): Promise<void>;
}

export interface Clock {
  /** Unix time in milliseconds. */
  now(): number;
}

/** HTTP client for outbound webhooks. A port, so that tests can record the calls. */
export interface HttpClient {
  fetch(url: string, init: RequestInit): Promise<Response>;
}

/** The email providers that have an adapter. See docs/plans/email-inbox.md. */
export const MAIL_PROVIDERS = ["resend", "brevo", "cloudflare"] as const;
export type MailProvider = (typeof MAIL_PROVIDERS)[number];

/** An outbound email, without the types of a provider. */
export interface OutboundMail {
  from: EmailAddress;
  to: EmailAddress[];
  cc: EmailAddress[];
  replyTo?: EmailAddress;
  subject: string;
  /** Plain text. An adapter that needs HTML makes it from this text. */
  text: string;
  /** `Message-ID` values, with the angle brackets. Sent only by an adapter with `threading`. */
  inReplyTo?: string;
  references?: string[];
  /** The same key on a second call sends no second email, if the provider supports it. */
  idempotencyKey: string;
}

export interface MailSent {
  /** The ID that the provider gives the message. It finds the message in the logs of the provider. */
  providerId: string;
}

/** Sends email through one provider. A test replaces it with a fake that records the messages. */
export interface MailSender {
  /** Null when no provider is configured. */
  readonly provider: MailProvider | null;
  readonly enabled: boolean;
  /** True when the provider sends `In-Reply-To` and `References`. */
  readonly threading: boolean;
  /** Throws `MailSendError` when the provider does not accept the message. */
  send(mail: OutboundMail): Promise<MailSent>;
}

/**
 * - `rejected`: the provider refused this message. The same message fails again.
 * - `quota`: the daily or monthly limit of the provider is used up.
 * - `temporary`: the provider failed and did not send. The same message can work later.
 * - `config`: the API key, the sending domain or the plan is wrong. An admin must change it.
 * - `unknown`: nobody knows if the provider sent the message, for example after a broken connection.
 *   A second send can give the customer two copies.
 */
export type MailErrorKind = "rejected" | "quota" | "temporary" | "config" | "unknown";

/** The one error type of every adapter. The message never contains the API key. */
export class MailSendError extends Error {
  constructor(
    readonly kind: MailErrorKind,
    message: string,
    /** The error code or name of the provider, for the logs. */
    readonly code: string | null = null,
  ) {
    super(message);
    this.name = "MailSendError";
  }
}
