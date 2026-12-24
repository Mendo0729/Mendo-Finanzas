import { randomUUID } from 'node:crypto';
import { prisma } from '../../config/database.js';
import { AUDIT_ACTIONS, AUDIT_ENTITY_TYPES } from '../../core/audit/audit.constants.js';
import {
  TRANSACTION_PAGE_SIZE,
  TRANSACTION_STATUSES,
  TRANSACTION_TYPES,
} from '../transactions/transaction.constants.js';

const { TRANSFER_OUT, TRANSFER_IN } = TRANSACTION_TYPES;
const { CONFIRMED, VOIDED } = TRANSACTION_STATUSES;
const transferSelect = {
  id: true,
  householdId: true,
  transferGroupId: true,
  accountId: true,
  account: { select: { name: true, currency: true } },
  creator: { select: { name: true } },
  createdBy: true,
  transactionType: true,
  transactionDate: true,
  amount: true,
  description: true,
  notes: true,
  status: true,
  deletedAt: true,
};

function groupWhere(householdId, transferGroupId) {
  return { householdId, transferGroupId, transactionType: { in: [TRANSFER_OUT, TRANSFER_IN] } };
}

function pair(rows) {
  const source = rows.find((row) => row.transactionType === TRANSFER_OUT);
  const destination = rows.find((row) => row.transactionType === TRANSFER_IN);
  return source && destination ? { source, destination } : null;
}

function isActive(transfer) {
  return [transfer.source, transfer.destination].every(
    (row) => row.status === CONFIRMED && !row.deletedAt,
  );
}

async function readPair(db, householdId, transferGroupId) {
  return pair(
    await db.transaction.findMany({
      where: groupWhere(householdId, transferGroupId),
      select: transferSelect,
    }),
  );
}

function auditSnapshot(row) {
  return {
    transferGroupId: row.transferGroupId,
    accountId: row.accountId.toString(),
    accountName: row.account.name,
    currency: row.account.currency,
    transactionType: row.transactionType,
    amount: row.amount.toFixed(2),
    transactionDate: row.transactionDate.toISOString().slice(0, 10),
    description: row.description,
    notes: row.notes,
    status: row.status,
    deletedAt: row.deletedAt?.toISOString() ?? null,
  };
}

function auditData(actor, action, row, before = null) {
  return {
    ...actor,
    action,
    entityType: AUDIT_ENTITY_TYPES.TRANSACTION,
    entityId: row.id,
    metadata: { ...(before ? { before: auditSnapshot(before) } : {}), after: auditSnapshot(row) },
  };
}

export function listTransferAccounts(householdId, currency) {
  return prisma.account.findMany({
    where: { householdId, currency, active: true },
    select: { id: true, name: true, currency: true },
    orderBy: [{ name: 'asc' }, { id: 'asc' }],
  });
}

export function listTransfers(householdId, requestedPage) {
  return prisma.$transaction(
    async (db) => {
      const where = { householdId, transactionType: TRANSFER_OUT, transferGroupId: { not: null } };
      const total = await db.transaction.count({ where });
      const totalPages = Math.max(1, Math.ceil(total / TRANSACTION_PAGE_SIZE));
      const page = Math.min(requestedPage, totalPages);
      const outgoing = await db.transaction.findMany({
        where,
        select: transferSelect,
        orderBy: [{ transactionDate: 'desc' }, { id: 'desc' }],
        skip: (page - 1) * TRANSACTION_PAGE_SIZE,
        take: TRANSACTION_PAGE_SIZE,
      });
      const incoming = await db.transaction.findMany({
        where: {
          householdId,
          transactionType: TRANSFER_IN,
          transferGroupId: { in: outgoing.map((row) => row.transferGroupId) },
        },
        select: transferSelect,
      });
      const byGroup = new Map(incoming.map((row) => [row.transferGroupId, row]));
      return {
        transfers: outgoing.map((source) => ({
          source,
          destination: byGroup.get(source.transferGroupId) ?? null,
        })),
        page,
        totalPages,
        total,
      };
    },
    { isolationLevel: 'RepeatableRead' },
  );
}

export function findTransfer(householdId, groupId) {
  return readPair(prisma, householdId, groupId);
}

export function createTransfer(householdId, input, actor) {
  return prisma.$transaction(async (db) => {
    // Share the idempotency namespace with the ordinary transaction endpoint.
    const lockKey = `transaction:${householdId}:${actor.userId}:${input.idempotencyKey}`;
    await db.$queryRaw`SELECT pg_advisory_xact_lock(hashtextextended(${lockKey}, 0))::text`;
    const existing = await db.transaction.findFirst({
      where: { householdId, createdBy: actor.userId, idempotencyKey: input.idempotencyKey },
      select: transferSelect,
    });
    if (existing) {
      const previous =
        existing.transferGroupId && (await readPair(db, householdId, existing.transferGroupId));
      const matches =
        previous &&
        existing.transactionType === TRANSFER_OUT &&
        previous.source.accountId === input.sourceAccountId &&
        previous.destination.accountId === input.destinationAccountId &&
        previous.source.amount.equals(input.amount) &&
        previous.source.transactionDate.getTime() === input.transactionDate.getTime() &&
        previous.source.description === input.description &&
        previous.source.notes === (input.notes ?? null);
      return matches ? { transfer: previous } : { error: 'IDEMPOTENCY_CONFLICT' };
    }

    // Share-lock the household and both accounts, in deterministic order, so
    // currency changes or account deactivation cannot race the creation.
    const [household] = await db.$queryRaw`
      SELECT currency FROM households WHERE id = ${householdId} FOR SHARE
    `;
    if (!household) {
      return { error: 'TRANSFER_ACCOUNT_NOT_FOUND' };
    }
    const accounts = await db.$queryRaw`
      SELECT id FROM accounts
      WHERE household_id = ${householdId}
        AND id IN (${input.sourceAccountId}, ${input.destinationAccountId})
        AND active = true AND currency = ${household.currency}
      ORDER BY id FOR SHARE
    `;
    if (accounts.length !== 2) {
      return { error: 'TRANSFER_ACCOUNT_NOT_FOUND' };
    }

    const common = {
      householdId,
      createdBy: actor.userId,
      categoryId: null,
      transferGroupId: randomUUID(),
      transactionDate: input.transactionDate,
      amount: input.amount,
      description: input.description,
      notes: input.notes ?? null,
      status: CONFIRMED,
    };
    const source = await db.transaction.create({
      data: {
        ...common,
        transactionType: TRANSFER_OUT,
        accountId: input.sourceAccountId,
        idempotencyKey: input.idempotencyKey,
      },
      select: transferSelect,
    });
    const destination = await db.transaction.create({
      data: { ...common, transactionType: TRANSFER_IN, accountId: input.destinationAccountId },
      select: transferSelect,
    });
    await db.auditLog.createMany({
      data: [source, destination].map((row) => auditData(actor, AUDIT_ACTIONS.CREATE, row)),
    });
    return { transfer: { source, destination } };
  });
}

export function voidTransfer(householdId, groupId, actor) {
  return prisma.$transaction(async (db) => {
    // Row locks serialize concurrent void requests; the second request finds
    // the final state and does not generate a second audit record.
    await db.$queryRaw`SELECT id FROM transactions
      WHERE household_id = ${householdId} AND transfer_group_id = ${groupId}::uuid
      ORDER BY id FOR UPDATE`;
    const before = await readPair(db, householdId, groupId);
    if (!before) {
      return { error: 'TRANSFER_NOT_FOUND' };
    }
    if (before.source.deletedAt && before.destination.deletedAt) {
      return { transfer: before };
    }
    if (!isActive(before)) {
      return { error: 'TRANSFER_NOT_ACTIVE' };
    }

    const result = await db.transaction.updateMany({
      where: { ...groupWhere(householdId, groupId), status: CONFIRMED, deletedAt: null },
      data: { status: VOIDED, deletedAt: new Date() },
    });
    if (result.count !== 2) {
      // Throw to ensure the transaction is rolled back, never a partial void.
      throw new Error('Transfer update did not affect both records.');
    }
    const after = await readPair(db, householdId, groupId);
    await db.auditLog.createMany({
      data: [
        auditData(actor, AUDIT_ACTIONS.VOID, after.source, before.source),
        auditData(actor, AUDIT_ACTIONS.VOID, after.destination, before.destination),
      ],
    });
    return { transfer: after };
  });
}
