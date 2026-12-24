import { randomUUID } from 'node:crypto';
import { buildAuditActor } from '../../core/audit/audit.constants.js';
import { financialDateKey } from '../../core/utils/financial-date.js';
import * as transferService from './transfer.service.js';

export async function listTransfers(request, response) {
  response.render('transfers/index', {
    pageTitle: 'Transferencias',
    result: await transferService.listTransfers(
      request.context.household.id,
      request.validated.query.page,
    ),
  });
}

export async function showCreateTransfer(request, response) {
  response.render('transfers/form', {
    pageTitle: 'Nueva transferencia',
    accounts: await transferService.listTransferAccounts(request.context.household),
    date: financialDateKey(),
    idempotencyKey: randomUUID(),
  });
}

export async function createTransfer(request, response) {
  const transfer = await transferService.createTransfer(
    request.context.household.id,
    request.validated.body,
    buildAuditActor(request),
  );
  response.redirect(303, `/transfers/${transfer.id}`);
}

export async function showTransfer(request, response) {
  response.render('transfers/detail', {
    pageTitle: 'Detalle de transferencia',
    transfer: await transferService.requireTransfer(
      request.context.household.id,
      request.validated.params.transferGroupId,
    ),
  });
}

export async function voidTransfer(request, response) {
  const transfer = await transferService.voidTransfer(
    request.context.household.id,
    request.validated.params.transferGroupId,
    buildAuditActor(request),
  );
  response.redirect(303, `/transfers/${transfer.id}`);
}
