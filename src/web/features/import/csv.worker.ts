/// <reference lib="webworker" />
import Papa from "papaparse";

/**
 * Reads a CSV file away from the main thread, so the page stays quick while a large file loads.
 * The file never leaves the browser as a file: the page sends its rows to the API in small batches.
 */
export interface ParsedCsv {
  ok: true;
  headers: string[];
  rows: string[][];
}
export interface ParseFailure {
  ok: false;
  message: string;
}

self.onmessage = (event: MessageEvent<File>) => {
  Papa.parse<string[]>(event.data, {
    skipEmptyLines: "greedy",
    complete: (result) => {
      const [first, ...rows] = result.data;
      if (!first || rows.length === 0) {
        const message = "The file needs a line with column titles and one row or more.";
        self.postMessage({ ok: false, message } satisfies ParseFailure);
        return;
      }
      // Each column gets a title that is not empty and is used one time.
      const seen = new Map<string, number>();
      const headers = first.map((title, index) => {
        const base = title.trim() === "" ? `Column ${index + 1}` : title.trim().slice(0, 150);
        const count = (seen.get(base) ?? 0) + 1;
        seen.set(base, count);
        return count === 1 ? base : `${base} (${count})`;
      });
      self.postMessage({ ok: true, headers, rows } satisfies ParsedCsv);
    },
    error: (error) => {
      self.postMessage({
        ok: false,
        message: `The file cannot be read: ${error.message}`,
      } satisfies ParseFailure);
    },
  });
};
