import type { z } from "zod";
import { assertCan, type Permission } from "../auth/policy";
import type { Ctx } from "../context";
import { AppError } from "../errors";

export interface ServiceMeta {
  /** A stable name, for example `people.create`. Used in the API reference and in errors. */
  readonly serviceName: string;
  readonly permission: Permission;
  readonly input: z.ZodType;
  readonly summary: string;
}

export type Service<I, O> = ((ctx: Ctx, input: unknown) => Promise<O>) &
  ServiceMeta & { readonly __input?: I };

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- a list of services of any shape
export type AnyService = Service<any, any>;

/**
 * Makes a service function. Every entry to the business logic goes through this wrapper, in this order:
 * 1. permission check on the server,
 * 2. input validation with the schema,
 * 3. the logic.
 * A route, an MCP tool and a test all call the same function, so none of them can skip a step.
 */
export function defineService<S extends z.ZodType, O>(def: {
  name: string;
  summary: string;
  permission: Permission;
  input: S;
  run: (ctx: Ctx, input: z.output<S>) => Promise<O>;
}): Service<z.input<S>, O> {
  const fn = async (ctx: Ctx, raw: unknown): Promise<O> => {
    assertCan(ctx.principal, def.permission);
    return def.run(ctx, parseInput(def.input, raw));
  };
  return Object.assign(fn, {
    serviceName: def.name,
    permission: def.permission,
    input: def.input,
    summary: def.summary,
  });
}

export function parseInput<S extends z.ZodType>(schema: S, raw: unknown): z.output<S> {
  const result = schema.safeParse(raw);
  if (result.success) return result.data;
  throw new AppError(
    "validation_failed",
    422,
    "The input is not valid",
    result.error.issues.map((issue) => ({ path: issue.path.join("."), message: issue.message })),
  );
}
