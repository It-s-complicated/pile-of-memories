/** Better Auth's provider ID for Pocket ID; also the last segment of the callback URL. */
export const OIDC_PROVIDER_ID = "pocket-id";

export function isApprovedAccount(
  providerId: string,
  accountId: string,
  approvedSubject: string | undefined,
): boolean {
  return providerId === OIDC_PROVIDER_ID && !!approvedSubject && accountId === approvedSubject;
}
