import { HOUSEHOLD_ROLES, getHouseholdRole } from '../households/household.roles.js';

const { OWNER, ADMIN, EDITOR, VIEWER } = HOUSEHOLD_ROLES;
export const INVITATION_STATUS = Object.freeze({
  PENDING: 1,
  ACCEPTED: 2,
  REVOKED: 3,
  DECLINED: 4,
  EXPIRED: 5,
});
export const INVITATION_TTL_MS = 7 * 24 * 60 * 60 * 1000;
export const MAX_PENDING_INVITATIONS = 50;

export function assignableRoles(actorRole) {
  if (actorRole === OWNER) return [ADMIN, EDITOR, VIEWER];
  if (actorRole === ADMIN) return [EDITOR, VIEWER];
  return [];
}

export function canManageRole(actorRole, targetRole) {
  return assignableRoles(actorRole).includes(targetRole);
}

export function roleOptions(actorRole) {
  return assignableRoles(actorRole).map(getHouseholdRole);
}

export function canTransferOwnership(actorRole, targetRole) {
  return actorRole === OWNER && [ADMIN, EDITOR, VIEWER].includes(targetRole);
}
