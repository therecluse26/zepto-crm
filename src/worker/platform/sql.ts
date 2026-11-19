/**
 * A small tagged template for SQL. It is the only way to make a query for the `Database` port.
 *
 * Every interpolated value becomes a bound parameter. An interpolated `Sql` fragment is joined in place.
 * Text can enter a statement only through the template literal itself or through `ident()`, which accepts
 * a fixed set of characters. So a value from a user can never become part of the SQL text.
 */

const BRAND: unique symbol = Symbol("Sql");

export interface Sql {
  readonly [BRAND]: true;
  readonly text: string;
  readonly params: readonly unknown[];
}

function make(text: string, params: readonly unknown[]): Sql {
  return { [BRAND]: true, text, params };
}

export function isSql(value: unknown): value is Sql {
  return typeof value === "object" && value !== null && BRAND in value;
}

export function sql(strings: TemplateStringsArray, ...values: unknown[]): Sql {
  let text = strings[0] ?? "";
  const params: unknown[] = [];
  for (let i = 0; i < values.length; i++) {
    const v = values[i];
    if (isSql(v)) {
      text += v.text;
      params.push(...v.params);
    } else {
      text += "?";
      params.push(toParam(v));
    }
    text += strings[i + 1] ?? "";
  }
  return make(text, params);
}

/** D1 accepts null, numbers, strings and buffers. Booleans become 0 or 1 and `undefined` becomes null. */
function toParam(v: unknown): unknown {
  if (v === undefined) return null;
  if (typeof v === "boolean") return v ? 1 : 0;
  return v;
}

/** Joins fragments with a separator, for example a list of conditions with `AND`. */
export function join(parts: readonly Sql[], separator: Sql): Sql {
  let text = "";
  const params: unknown[] = [];
  parts.forEach((p, i) => {
    if (i > 0) {
      text += separator.text;
      params.push(...separator.params);
    }
    text += p.text;
    params.push(...p.params);
  });
  return make(text, params);
}

const IDENT = /^[A-Za-z_][A-Za-z0-9_]*(\.[A-Za-z_][A-Za-z0-9_]*)?$/;

/**
 * A table or column name. Call it only with names from a fixed list in the code, never with a name from a
 * request. The pattern check is a second barrier.
 */
export function ident(name: string): Sql {
  if (!IDENT.test(name)) throw new Error(`Invalid SQL identifier: ${name}`);
  return make(name, []);
}

export const empty: Sql = make("", []);

/** `a AND b AND c`, or `1` when the list is empty. */
export function and(parts: readonly Sql[]): Sql {
  if (parts.length === 0) return make("1", []);
  return make(
    "(" + join(parts, make(" AND ", [])).text + ")",
    parts.flatMap((p) => p.params),
  );
}

export function or(parts: readonly Sql[]): Sql {
  if (parts.length === 0) return make("0", []);
  return make(
    "(" + join(parts, make(" OR ", [])).text + ")",
    parts.flatMap((p) => p.params),
  );
}
