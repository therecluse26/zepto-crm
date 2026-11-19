import type { Sql } from "./sql";

/**
 * Ports: the small interfaces between the business logic and the platform.
 * Only `cloudflare.ts` implements them with Cloudflare bindings.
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
