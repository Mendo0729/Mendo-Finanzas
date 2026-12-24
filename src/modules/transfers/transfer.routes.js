import { Router } from 'express';
import { validate } from '../../core/middleware/validate.js';
import { verifyCsrfToken } from '../../core/security/csrf.js';
import { asyncHandler } from '../../core/utils/async-handler.js';
import { requireAuthentication } from '../auth/auth.middleware.js';
import {
  requireHouseholdMembership,
  requireHouseholdPermission,
} from '../households/household.middleware.js';
import { HOUSEHOLD_PERMISSIONS } from '../households/household.roles.js';
import {
  createTransferSchema,
  transferIdSchema,
  transferQuerySchema,
} from '../transactions/transaction.schemas.js';
import {
  createTransfer,
  listTransfers,
  showCreateTransfer,
  showTransfer,
  voidTransfer,
} from './transfer.controller.js';

export const transferRouter = Router();
const view = requireHouseholdPermission(HOUSEHOLD_PERMISSIONS.TRANSACTIONS_VIEW);
const manage = requireHouseholdPermission(HOUSEHOLD_PERMISSIONS.TRANSACTIONS_MANAGE);
transferRouter.use(requireAuthentication, requireHouseholdMembership);
transferRouter.get(
  '/',
  view,
  validate({ query: transferQuerySchema }),
  asyncHandler(listTransfers),
);
transferRouter.get('/new', manage, asyncHandler(showCreateTransfer));
transferRouter.post(
  '/',
  manage,
  verifyCsrfToken,
  validate({ body: createTransferSchema }),
  asyncHandler(createTransfer),
);
transferRouter.get(
  '/:transferGroupId',
  view,
  validate({ params: transferIdSchema }),
  asyncHandler(showTransfer),
);
transferRouter.post(
  '/:transferGroupId/void',
  manage,
  verifyCsrfToken,
  validate({ params: transferIdSchema }),
  asyncHandler(voidTransfer),
);
