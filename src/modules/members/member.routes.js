import { Router } from 'express';
import { validate } from '../../core/middleware/validate.js';
import { createRateLimiter } from '../../core/middleware/rate-limit.js';
import { PostgresRateLimitStore } from '../../core/security/postgres-rate-limit-store.js';
import { verifyCsrfToken } from '../../core/security/csrf.js';
import { asyncHandler } from '../../core/utils/async-handler.js';
import { requireAuthentication } from '../auth/auth.middleware.js';
import {
  requireHouseholdMembership,
  requireHouseholdPermission,
} from '../households/household.middleware.js';
import { HOUSEHOLD_PERMISSIONS } from '../households/household.roles.js';
import {
  confirmSchema,
  inviteSchema,
  invitationIdSchema,
  memberIdSchema,
  memberRoleSchema,
} from './member.schemas.js';
import * as controller from './member.controller.js';

export const memberRouter = Router();
const view = requireHouseholdPermission(HOUSEHOLD_PERMISSIONS.MEMBERS_VIEW);
const manage = requireHouseholdPermission(HOUSEHOLD_PERMISSIONS.MEMBERS_MANAGE);
const transfer = requireHouseholdPermission(HOUSEHOLD_PERMISSIONS.HOUSEHOLD_TRANSFER_OWNERSHIP);
const inviteLimiter = createRateLimiter({
  windowMs: 60 * 60 * 1000,
  limit: 20,
  keyGenerator: (request) => request.context.user.id.toString(),
  store: new PostgresRateLimitStore({ scope: 'members.invite.user' }),
});

memberRouter.use(requireAuthentication);
// Incoming invitations are scoped by the signed-in user's verified email.
memberRouter.get('/invitations', asyncHandler(controller.showIncoming));
memberRouter.post(
  '/invitations/:invitationId/accept',
  verifyCsrfToken,
  validate({ params: invitationIdSchema }),
  asyncHandler(controller.acceptInvitation),
);
memberRouter.post(
  '/invitations/:invitationId/decline',
  verifyCsrfToken,
  validate({ params: invitationIdSchema }),
  asyncHandler(controller.declineInvitation),
);

memberRouter.use(requireHouseholdMembership);
memberRouter.get('/', view, asyncHandler(controller.showMembers));
memberRouter.post(
  '/invite',
  manage,
  verifyCsrfToken,
  inviteLimiter,
  validate({ body: inviteSchema }),
  asyncHandler(controller.inviteMember),
);
memberRouter.post(
  '/invitations/:invitationId/revoke',
  manage,
  verifyCsrfToken,
  validate({ params: invitationIdSchema }),
  asyncHandler(controller.revokeInvitation),
);
memberRouter.post(
  '/leave',
  view,
  verifyCsrfToken,
  validate({ body: confirmSchema }),
  asyncHandler(controller.leaveHousehold),
);
memberRouter.post(
  '/:userId/role',
  manage,
  verifyCsrfToken,
  validate({ params: memberIdSchema, body: memberRoleSchema }),
  asyncHandler(controller.updateRole),
);
memberRouter.post(
  '/:userId/remove',
  manage,
  verifyCsrfToken,
  validate({ params: memberIdSchema, body: confirmSchema }),
  asyncHandler(controller.removeMember),
);
memberRouter.post(
  '/:userId/transfer-ownership',
  transfer,
  verifyCsrfToken,
  validate({ params: memberIdSchema, body: confirmSchema }),
  asyncHandler(controller.transferOwnership),
);
