import { createRemoteJWKSet, jwtVerify, type JWTVerifyGetKey } from "jose";
import type { AccessConfig } from "../env";
import { unauthenticated } from "../errors";

export interface AccessIdentity {
  email: string;
  name: string | null;
}

export type AccessVerifier = (jwt: string) => Promise<AccessIdentity>;

/**
 * Validates the JWT that Cloudflare Access adds to each request.
 *
 * Checks: RS256 signature with the keys of the team, issuer, audience and expiry.
 * `createRemoteJWKSet` keeps the keys in the memory of the isolate, so most requests need no fetch.
 * A test passes `keys` to use a local key set.
 */
export function accessVerifier(access: AccessConfig, keys?: JWTVerifyGetKey): AccessVerifier {
  const getKey = keys ?? createRemoteJWKSet(new URL(access.certsUrl));
  return async (jwt) => {
    let payload;
    try {
      ({ payload } = await jwtVerify(jwt, getKey, {
        issuer: access.issuer,
        audience: access.aud,
        algorithms: ["RS256"],
        clockTolerance: 5,
      }));
    } catch {
      throw unauthenticated("The Cloudflare Access token is not valid");
    }
    // A service token has no email. The app accepts only tokens of people.
    const email = typeof payload.email === "string" ? payload.email.trim().toLowerCase() : "";
    if (!email) throw unauthenticated("The Cloudflare Access token has no email address");
    return { email, name: typeof payload.name === "string" ? payload.name : null };
  };
}
