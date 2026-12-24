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
  createTransaction,
  listTransactions,
  showCreateTransaction,
  showEditTransaction,
  showTransaction,
  updateTransaction,
  voidTransaction,
} from './transaction.controller.js';
import {
  createTransactionSchema,
  transactionBodySchema,
  transactionIdSchema,
  transactionQuerySchema,
} from './transaction.schemas.js';

export const transactionRouter = Router();

transactionRouter.use(requireAuthentication, requireHouseholdMembership);

transactionRouter.get(
  '/',
  requireHouseholdPermission(HOUSEHOLD_PERMISSIONS.TRANSACTIONS_VIEW),
  validate({ query: transactionQuerySchema }),
  asyncHandler(listTransactions),
);
transactionRouter.get(
  '/new',
  requireHouseholdPermission(HOUSEHOLD_PERMISSIONS.TRANSACTIONS_MANAGE),
  asyncHandler(showCreateTransaction),
);
transactionRouter.post(
  '/',
  requireHouseholdPermission(HOUSEHOLD_PERMISSIONS.TRANSACTIONS_MANAGE),
  verifyCsrfToken,
  validate({ body: createTransactionSchema }),
  asyncHandler(createTransaction),
);
transactionRouter.get(
  '/:transactionId/edit',
  requireHouseholdPermission(HOUSEHOLD_PERMISSIONS.TRANSACTIONS_MANAGE),
  validate({ params: transactionIdSchema }),
  asyncHandler(showEditTransaction),
);
transactionRouter.post(
  '/:transactionId/void',
  requireHouseholdPermission(HOUSEHOLD_PERMISSIONS.TRANSACTIONS_MANAGE),
  verifyCsrfToken,
  validate({ params: transactionIdSchema }),
  asyncHandler(voidTransaction),
);
transactionRouter.post(
  '/:transactionId',
  requireHouseholdPermission(HOUSEHOLD_PERMISSIONS.TRANSACTIONS_MANAGE),
  verifyCsrfToken,
  validate({ params: transactionIdSchema, body: transactionBodySchema }),
  asyncHandler(updateTransaction),
);
transactionRouter.get(
  '/:transactionId',
  requireHouseholdPermission(HOUSEHOLD_PERMISSIONS.TRANSACTIONS_VIEW),
  validate({ params: transactionIdSchema }),
  asyncHandler(showTransaction),
);
