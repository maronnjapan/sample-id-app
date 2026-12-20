/**
 * the dependencies the ciba feature adds for its own steps
 * (the context hook of feature.ts returns them).
 */
import type { CibaAuthenticationRequestStore, CibaLoginTransactionStore } from './request-store.js';

/** Resolves a login_hint to the subject the authentication request is for; null when no user matches (CIBA Core 1.0 §7.1). */
export type CibaUserResolver = (
  loginHint: string,
) => Promise<{ subject: string } | null> | { subject: string } | null;

declare module '../../dependencies.js' {
  interface ProviderDependencies {
    /** The backchannel authentication requests (store.ts). */
    cibaAuthenticationRequestStore: CibaAuthenticationRequestStore;
    /** The transactions of the authentication device screens (store.ts). */
    cibaLoginTransactionStore: CibaLoginTransactionStore;
    /** The `cibaUserResolver` option, or the default that reads login_hint as a username of the user store. */
    cibaUserResolver: CibaUserResolver;
  }
}
