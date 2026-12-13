/**
 * What the session resolver of this OP reads (the sessionResolver of the
 * dependencies, used for SSO, prompt=none and max_age: OIDC Core 1.0
 * §3.1.2.1 / §3.1.2.3).
 *
 * The resolver takes the values the edge took out of the request, not the
 * request itself, so the authorize steps that call it run without a
 * framework. By default that is the Cookie header alone. An app whose
 * sessions need another value of the request (a header of its own, say) adds
 * a member to SessionRequestInput:
 *
 *   declare module './oidc-provider/session.js' {
 *     interface SessionRequestInput { deviceId: string | null }
 *   }
 *
 * and supplies customSessionRequestInputOf at the edge, which takes the
 * added members out of the request (edge.ts): the option of createApp() /
 * applyOidc(), or in the Next.js output the function of that name in
 * provider.ts. Once a member is added, the type check requires it.
 */
import type { SessionResolver } from '@maronn-openid-connect/core';

/** The values of a request the session resolver reads. */
export interface SessionRequestInput {
  /** The value of the Cookie header; null when the request has none. */
  cookie: string | null;
}

/** The members an app added to SessionRequestInput: everything but the Cookie header. */
export type CustomSessionRequestInput = Omit<SessionRequestInput, 'cookie'>;

/** The session resolver of this OP: it finds the session from SessionRequestInput. */
export type ProviderSessionResolver = SessionResolver<SessionRequestInput>;
