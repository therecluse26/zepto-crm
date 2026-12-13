/** Money is stored in minor units of the workspace currency, for example cents. */

const digitsCache = new Map<string, number>();

/** The number of decimal places of a currency: 2 for USD, 0 for JPY. */
export function fractionDigits(currency: string): number {
  let digits = digitsCache.get(currency);
  if (digits === undefined) {
    try {
      digits =
        new Intl.NumberFormat("en", { style: "currency", currency }).resolvedOptions()
          .maximumFractionDigits ?? 2;
    } catch {
      digits = 2;
    }
    digitsCache.set(currency, digits);
  }
  return digits;
}

/** Reads "1,200.50" or "1200" as minor units. An empty text is 0. Returns null if the text is not an amount. */
export function parseMoney(text: string, currency: string): number | null {
  if (text.trim() === "") return 0;
  // Text without a digit, for example "TBD", is not an amount.
  if (!/\d/.test(text)) return null;
  const clean = text.replace(/[^\d.,-]/g, "").replace(/,(?=\d{3}(\D|$))/g, "").replace(",", "."); // prettier-ignore
  const major = Number(clean);
  if (!Number.isFinite(major) || major < 0) return null;
  return Math.round(major * 10 ** fractionDigits(currency));
}

/** Minor units as a plain decimal number, for example 120050 gives "1200.50". For CSV files and inputs. */
export function moneyText(value: number, currency: string): string {
  const digits = fractionDigits(currency);
  const major = value / 10 ** digits;
  return Number.isInteger(major) ? String(major) : major.toFixed(digits);
}
