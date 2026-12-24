import { AuthorizationError, ConflictError, NotFoundError } from '../../core/errors/app-error.js';
import { getHouseholdRole, HOUSEHOLD_ROLES } from '../households/household.roles.js';
import { canManageRole, canTransferOwnership, roleOptions } from './member.policy.js';
import * as repository from './member.repository.js';

function result(value) {
  const { error } = value;
  if (!error) return value;
  const messages = {
    DENIED: 'Tu rol no permite realizar esta acción.',
    VERIFIED_EMAIL_REQUIRED: 'Verifica tu correo para acceder a las invitaciones.',
    INVITATION_NOT_FOUND: 'La invitación no existe o ya no está disponible.',
    MEMBER_NOT_FOUND: 'El integrante solicitado no existe.',
    ALREADY_MEMBER: 'Esa persona ya es integrante del espacio.',
    INVITATION_PENDING: 'Ya existe una invitación pendiente para ese correo.',
    INVITATION_LIMIT:
      'Hay demasiadas invitaciones pendientes. Revoca alguna o espera a que expire.',
    OWNER_INTEGRITY: 'No se puede transferir la propiedad: revisa los propietarios existentes.',
  };
  const message = messages[error];
  if (error === 'DENIED' || error === 'VERIFIED_EMAIL_REQUIRED') {
    throw new AuthorizationError(message, { code: error });
  }
  if (error === 'INVITATION_NOT_FOUND' || error === 'MEMBER_NOT_FOUND') {
    throw new NotFoundError(message, { code: error });
  }
  throw new ConflictError(message, { code: error });
}

export async function listMembers(householdId, userId) {
  const { role, members, invitations } = result(await repository.listMembers(householdId, userId));
  const options = roleOptions(role);
  return {
    roleOptions: options,
    mayLeave: role !== HOUSEHOLD_ROLES.OWNER,
    members: members.map((member) => ({
      userId: member.userId.toString(),
      name: member.user.name,
      email: options.length ? member.user.email : null,
      role: getHouseholdRole(member.role),
      joinedAt: member.joinedAt,
      isSelf: member.userId === userId,
      canManage: member.userId !== userId && canManageRole(role, member.role),
      canTransfer:
        canTransferOwnership(role, member.role) &&
        member.user.status === 1 &&
        Boolean(member.user.emailVerifiedAt),
    })),
    invitations: invitations.map((invitation) => ({
      id: invitation.id.toString(),
      email: invitation.email,
      role: getHouseholdRole(invitation.role),
      expiresAt: invitation.expiresAt,
      canRevoke: canManageRole(role, invitation.role),
    })),
  };
}

export async function inviteMember(householdId, actor, input) {
  return result(await repository.inviteMember(householdId, actor, input));
}
export async function revokeInvitation(householdId, invitationId, actor) {
  return result(await repository.revokeInvitation(householdId, invitationId, actor));
}
export async function listIncoming(userId) {
  const { invitations } = result(await repository.listIncoming(userId));
  return invitations.map((invitation) => ({
    id: invitation.id.toString(),
    householdName: invitation.household.name,
    issuerName: invitation.issuer.name,
    role: getHouseholdRole(invitation.role),
    expiresAt: invitation.expiresAt,
  }));
}
export async function respondToInvitation(invitationId, actor, accept) {
  return result(await repository.respondToInvitation(invitationId, actor, accept));
}
export async function changeMember(householdId, targetId, actor, newRole = null) {
  return result(await repository.changeMember(householdId, targetId, actor, newRole));
}
export async function leaveHousehold(householdId, actor) {
  return result(await repository.leaveHousehold(householdId, actor));
}
export async function transferOwnership(householdId, targetId, actor) {
  return result(await repository.transferOwnership(householdId, targetId, actor));
}
