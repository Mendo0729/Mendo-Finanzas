import { buildAuditActor } from '../../core/audit/audit.constants.js';
import { saveSession } from '../../core/utils/session.js';
import * as service from './member.service.js';

export async function showMembers(request, response) {
  response.render('members/index', {
    pageTitle: 'Integrantes',
    data: await service.listMembers(request.context.household.id, request.context.user.id),
  });
}
export async function inviteMember(request, response) {
  await service.inviteMember(
    request.context.household.id,
    buildAuditActor(request),
    request.validated.body,
  );
  response.redirect(303, '/members');
}
export async function revokeInvitation(request, response) {
  await service.revokeInvitation(
    request.context.household.id,
    request.validated.params.invitationId,
    buildAuditActor(request),
  );
  response.redirect(303, '/members');
}
export async function showIncoming(request, response) {
  response.render('members/invitations', {
    pageTitle: 'Mis invitaciones',
    invitations: await service.listIncoming(request.context.user.id),
  });
}
export async function acceptInvitation(request, response) {
  await service.respondToInvitation(
    request.validated.params.invitationId,
    buildAuditActor(request, null),
    true,
  );
  // Do not switch the active space without the recipient's explicit choice.
  // Redirect to the existing selection screen, with the new space available.
  response.redirect(303, '/households/select');
}
export async function declineInvitation(request, response) {
  await service.respondToInvitation(
    request.validated.params.invitationId,
    buildAuditActor(request, null),
    false,
  );
  response.redirect(303, '/members/invitations');
}
export async function updateRole(request, response) {
  await service.changeMember(
    request.context.household.id,
    request.validated.params.userId,
    buildAuditActor(request),
    request.validated.body.role,
  );
  response.redirect(303, '/members');
}
export async function removeMember(request, response) {
  await service.changeMember(
    request.context.household.id,
    request.validated.params.userId,
    buildAuditActor(request),
  );
  response.redirect(303, '/members');
}
export async function leaveHousehold(request, response) {
  await service.leaveHousehold(request.context.household.id, buildAuditActor(request));
  delete request.session.householdId;
  delete request.session.householdSelectedAt;
  await saveSession(request);
  response.redirect(303, '/households/select');
}
export async function transferOwnership(request, response) {
  await service.transferOwnership(
    request.context.household.id,
    request.validated.params.userId,
    buildAuditActor(request),
  );
  response.redirect(303, '/members');
}
