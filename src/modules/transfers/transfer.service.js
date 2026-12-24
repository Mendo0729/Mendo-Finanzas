import { ConflictError, NotFoundError, ValidationError } from '../../core/errors/app-error.js';
import { TRANSACTION_STATUSES } from '../transactions/transaction.constants.js';
import * as repository from './transfer.repository.js';

function mapTransfer({ source, destination }) {
  const complete = Boolean(destination);
  const voided = Boolean(source.deletedAt && destination?.deletedAt);
  const active =
    complete &&
    !source.deletedAt &&
    !destination.deletedAt &&
    source.status === TRANSACTION_STATUSES.CONFIRMED &&
    destination.status === TRANSACTION_STATUSES.CONFIRMED;
  return {
    id: source.transferGroupId,
    sourceName: source.account.name,
    sourceCurrency: source.account.currency,
    destinationName: destination?.account.name ?? 'No disponible',
    destinationCurrency: destination?.account.currency ?? null,
    amount: source.amount.toFixed(2),
    description: source.description,
    notes: source.notes,
    date: source.transactionDate.toISOString().slice(0, 10),
    creatorName: source.creator.name,
    active,
    complete,
    statusLabel: voided
      ? 'Anulada'
      : active
        ? 'Confirmada'
        : complete
          ? 'No disponible'
          : 'Incompleta',
  };
}

function requireResult(result) {
  switch (result.error) {
    case 'IDEMPOTENCY_CONFLICT':
      throw new ConflictError('El formulario ya fue utilizado para otro movimiento.', {
        code: result.error,
      });
    case 'TRANSFER_ACCOUNT_NOT_FOUND':
      throw new NotFoundError('Selecciona dos cuentas activas del espacio con su moneda base.', {
        code: result.error,
      });
    case 'TRANSFER_NOT_FOUND':
      throw new NotFoundError('La transferencia solicitada no existe.', { code: result.error });
    case 'TRANSFER_NOT_ACTIVE':
      throw new ConflictError('La transferencia no está disponible para anulación.', {
        code: result.error,
      });
    default:
      return mapTransfer(result.transfer);
  }
}

export async function listTransfers(householdId, page) {
  const result = await repository.listTransfers(householdId, page);
  return { ...result, transfers: result.transfers.map(mapTransfer) };
}

export async function listTransferAccounts(household) {
  const accounts = await repository.listTransferAccounts(household.id, household.currency);
  return accounts.map((account) => ({ ...account, id: account.id.toString() }));
}

export async function requireTransfer(householdId, groupId) {
  const transfer = await repository.findTransfer(householdId, groupId);
  return requireResult(transfer ? { transfer } : { error: 'TRANSFER_NOT_FOUND' });
}

export async function createTransfer(householdId, input, actor) {
  if (
    typeof input.idempotencyKey !== 'string' ||
    !/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(
      input.idempotencyKey,
    )
  ) {
    throw new ValidationError('El formulario expiró. Abre uno nuevo.', {
      code: 'TRANSFER_INVALID_KEY',
    });
  }
  if (input.sourceAccountId === input.destinationAccountId) {
    throw new ValidationError('Selecciona dos cuentas diferentes.', {
      code: 'TRANSFER_SAME_ACCOUNT',
    });
  }
  return requireResult(await repository.createTransfer(householdId, input, actor));
}

export async function voidTransfer(householdId, groupId, actor) {
  return requireResult(await repository.voidTransfer(householdId, groupId, actor));
}
