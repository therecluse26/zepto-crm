/**
 * UUIDv7 record IDs (RFC 9562).
 *
 * Layout: 48 bits of Unix time in milliseconds, 4 bits of version, a 12-bit counter, 2 bits of variant and
 * 62 random bits. The counter keeps IDs from one millisecond in the order in which they were made. This
 * matters in a Worker, where the clock does not move during one request.
 */

let lastMs = -1;
let counter = 0;

const HEX: string[] = [];
for (let i = 0; i < 256; i++) HEX.push((i + 0x100).toString(16).slice(1));

export function uuidv7(now: number = Date.now()): string {
  const rand = new Uint8Array(10);
  crypto.getRandomValues(rand);

  if (now > lastMs) {
    lastMs = now;
    // Start in the low half of the counter range, so one millisecond has room for 2,048 or more IDs.
    counter = (((rand[0] ?? 0) << 8) | (rand[1] ?? 0)) & 0x7ff;
  } else {
    counter++;
    if (counter > 0xfff) {
      // The counter is full. Move the timestamp forward by one millisecond.
      lastMs++;
      counter = 0;
    }
  }
  const ms = lastMs;

  const b = new Uint8Array(16);
  b[0] = Math.floor(ms / 0x10000000000) & 0xff;
  b[1] = Math.floor(ms / 0x100000000) & 0xff;
  b[2] = Math.floor(ms / 0x1000000) & 0xff;
  b[3] = Math.floor(ms / 0x10000) & 0xff;
  b[4] = Math.floor(ms / 0x100) & 0xff;
  b[5] = ms & 0xff;
  b[6] = 0x70 | ((counter >> 8) & 0x0f);
  b[7] = counter & 0xff;
  b[8] = 0x80 | ((rand[2] ?? 0) & 0x3f);
  for (let i = 9; i < 16; i++) b[i] = rand[i - 6] ?? 0;

  let s = "";
  for (let i = 0; i < 16; i++) {
    s += HEX[b[i] ?? 0] ?? "";
    if (i === 3 || i === 5 || i === 7 || i === 9) s += "-";
  }
  return s;
}

const UUID_V7 = /^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

/** True if `value` is a lowercase UUIDv7. The server accepts only this form for IDs made by a client. */
export function isUuidV7(value: unknown): value is string {
  return typeof value === "string" && UUID_V7.test(value);
}

/** The time that is stored in a UUIDv7, in milliseconds. */
export function uuidv7Time(id: string): number {
  return parseInt(id.slice(0, 8) + id.slice(9, 13), 16);
}

/** The smallest UUIDv7 text for a time. Use it as a range bound: IDs made at or after `ms` sort above it. */
export function uuidv7Floor(ms: number): string {
  const hex = Math.max(0, Math.floor(ms)).toString(16).padStart(12, "0");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-7000-8000-000000000000`;
}
