import { WAG_DRAFT_02_GRANT_PROFILE, WAG_DRAFT_02_GRANT_TYPE } from '@maronn-openid-connect/experimental/wag-draft-02';
import { defineFeature } from '../feature.js';

/**
 * EXPERIMENTAL — Workload Authorization Grant, the authorization server role
 * (draft-carleton-workload-authz-grant-02, the SECOND revision of an
 * individual IETF draft): the token endpoint accepts the assertion a
 * registered Workload Identity Provider signed for one Agent
 * (typ: oauth-wag+jwt) on the jwt-bearer grant and issues an access token for
 * that Agent, in the dispatch-wag-draft-02 block of
 * endpoints/token/pipeline.ts. No client is registered per Agent. The list of
 * registrations is empty by default (config.ts), so nothing is accepted until
 * you register a Workload Identity Provider.
 *
 * Every name of this feature carries `wag-draft-02`: it follows that revision
 * only, and a later revision may change claims, requirements and identifiers.
 *
 * Backed by @maronn-openid-connect/experimental, whose API is NOT stable: it
 * may change in a breaking way between releases.
 */
export const wagDraft02 = defineFeature({
  id: 'wag-draft-02',
  token: { grants: [WAG_DRAFT_02_GRANT_TYPE] },
  discovery: () => ({
    // WAG draft-02 §8: this OP processes the WAG grant profile on the
    // jwt-bearer grant (which token.grants adds to grant_types_supported).
    // Which Workload Identity Providers are registered is not disclosed here.
    authorization_grant_profiles_supported: [WAG_DRAFT_02_GRANT_PROFILE],
  }),
});
