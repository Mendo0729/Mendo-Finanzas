import { Prisma } from '@prisma/client';
import { TRANSACTION_STATUSES, TRANSACTION_TYPES } from '../transactions/transaction.constants.js';
import { prisma } from '../../config/database.js';
import { AUDIT_ACTIONS, AUDIT_ENTITY_TYPES } from '../../core/audit/audit.constants.js';

const accountSelect = Object.freeze({
  id: true,
  householdId: true,
  name: true,
  accountType: true,
  currency: true,
  initialBalance: true,
  creditLimit: true,
  closingDay: true,
  paymentDay: true,
  active: true,
  createdAt: true,
  updatedAt: true,
  _count: { select: { transactions: true } },
});

export function listAccounts(householdId, asOfDate) {
  return prisma.$transaction(
    async (db) => {
      const accounts = await db.account.findMany({
        where: { householdId },
        select: accountSelect,
        orderBy: [{ active: 'desc' }, { name: 'asc' }],
      });
      const rows = await db.transaction.groupBy({
        by: ['accountId', 'transactionType'],
        where: {
          householdId,
          deletedAt: null,
          status: TRANSACTION_STATUSES.CONFIRMED,
          transactionDate: { lte: asOfDate },
        },
        _sum: { amount: true },
      });
      const balances = new Map(
        accounts.map((account) => [account.id, new Prisma.Decimal(account.initialBalance)]),
      );
      for (const row of rows) {
        const balance = balances.get(row.accountId);
        const amount = row._sum.amount;
        if (balance && amount) {
          const positive = [TRANSACTION_TYPES.INCOME, TRANSACTION_TYPES.TRANSFER_IN].includes(
            row.transactionType,
          );
          balances.set(row.accountId, positive ? balance.plus(amount) : balance.minus(amount));
        }
      }
      return accounts.map((account) => ({ ...account, currentBalance: balances.get(account.id) }));
    },
    { isolationLevel: 'RepeatableRead' },
  );
}

export function findAccount(householdId, accountId) {
  return prisma.account.findFirst({
    where: { id: accountId, householdId },
    select: accountSelect,
  });
}

function auditData(actor, action, entityId, metadata) {
  return {
    ...actor,
    action,
    entityType: AUDIT_ENTITY_TYPES.ACCOUNT,
    entityId,
    metadata,
  };
}

export function createAccount(householdId, data, actor) {
  return prisma.$transaction(async (transaction) => {
    // Serialize account creation with changes to the household currency.
    const [household] = await transaction.$queryRaw`
      SELECT currency FROM "households" WHERE id = ${householdId} FOR SHARE
    `;
    if (!household || household.currency !== data.currency) {
      return { error: 'ACCOUNT_CURRENCY_MISMATCH' };
    }

    const account = await transaction.account.create({
      data: { householdId, ...data },
      select: accountSelect,
    });

    await transaction.auditLog.create({
      data: auditData(actor, AUDIT_ACTIONS.CREATE, account.id, {
        after: {
          name: account.name,
          accountType: account.accountType,
          currency: account.currency,
          initialBalance: account.initialBalance.toString(),
          creditLimit: account.creditLimit?.toString() ?? null,
          closingDay: account.closingDay,
          paymentDay: account.paymentDay,
          active: account.active,
        },
      }),
    });

    return { account };
  });
}

export function updateAccount(householdId, accountId, data, actor) {
  return prisma.$transaction(async (transaction) => {
    const before = await transaction.account.findFirst({
      where: { id: accountId, householdId },
      select: accountSelect,
    });
    if (!before) {
      return { error: 'ACCOUNT_NOT_FOUND' };
    }
    if (before.currency !== data.currency) {
      return { error: 'ACCOUNT_CURRENCY_LOCKED' };
    }

    const account = await transaction.account.update({
      where: { id: accountId, householdId },
      data,
      select: accountSelect,
    });

    await transaction.auditLog.create({
      data: auditData(actor, AUDIT_ACTIONS.UPDATE, account.id, {
        before: {
          name: before.name,
          accountType: before.accountType,
          currency: before.currency,
          initialBalance: before.initialBalance.toString(),
          creditLimit: before.creditLimit?.toString() ?? null,
          closingDay: before.closingDay,
          paymentDay: before.paymentDay,
        },
        after: {
          name: account.name,
          accountType: account.accountType,
          currency: account.currency,
          initialBalance: account.initialBalance.toString(),
          creditLimit: account.creditLimit?.toString() ?? null,
          closingDay: account.closingDay,
          paymentDay: account.paymentDay,
        },
      }),
    });

    return { account };
  });
}

export function setAccountActive(householdId, accountId, active, actor) {
  return prisma.$transaction(async (transaction) => {
    const account = await transaction.account.findFirst({
      where: { id: accountId, householdId },
      select: accountSelect,
    });
    if (!account) {
      return null;
    }
    if (account.active === active) {
      return account;
    }

    const updated = await transaction.account.update({
      where: { id: accountId },
      data: { active },
      select: accountSelect,
    });

    await transaction.auditLog.create({
      data: auditData(
        actor,
        active ? AUDIT_ACTIONS.ACTIVATE : AUDIT_ACTIONS.DEACTIVATE,
        account.id,
        { before: { active: account.active }, after: { active } },
      ),
    });

    return updated;
  });
}
