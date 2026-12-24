import assert from 'node:assert/strict';
import { before, after, test } from 'node:test';
import { randomUUID } from 'node:crypto';
import { prisma } from '../src/config/database.js';
import { AUDIT_ACTIONS, AUDIT_ENTITY_TYPES } from '../src/core/audit/audit.constants.js';
import { HOUSEHOLD_ROLES } from '../src/modules/households/household.roles.js';
import * as transfers from '../src/modules/transfers/transfer.service.js';
import * as accounts from '../src/modules/accounts/account.service.js';
import * as transactions from '../src/modules/transactions/transaction.service.js';
import { getDashboardData } from '../src/modules/home/home.service.js';

let user, household, external, source, destination, inactive, foreign, externalAccount, category;
const now = new Date('2026-12-23T17:00:00Z');
const date = new Date('2026-12-23T00:00:00Z');
const email = `transfers-${Date.now()}@test.local`;
let actor;
function input(overrides = {}) {
  return {
    sourceAccountId: source.id,
    destinationAccountId: destination.id,
    amount: '125.50',
    description: 'Traslado a ahorros',
    notes: null,
    transactionDate: date,
    idempotencyKey: randomUUID(),
    ...overrides,
  };
}

before(async () => {
  user = await prisma.user.create({
    data: { name: 'Transfer test', email, passwordHash: 'TEST_ONLY_HASH' },
  });
  [household, external] = await Promise.all(
    ['Principal', 'Externo'].map((name) =>
      prisma.household.create({ data: { name, currency: 'USD', createdBy: user.id } }),
    ),
  );
  await prisma.householdMember.createMany({
    data: [household, external].map(({ id }) => ({
      householdId: id,
      userId: user.id,
      role: HOUSEHOLD_ROLES.OWNER,
    })),
  });
  const makeAccount = (space, name, balance, currency = 'USD', active = true) =>
    prisma.account.create({
      data: {
        householdId: space.id,
        name,
        currency,
        active,
        initialBalance: balance,
        accountType: 2,
      },
    });
  [source, destination, inactive, foreign, externalAccount] = await Promise.all([
    makeAccount(household, 'Origen', '500'),
    makeAccount(household, 'Destino', '100'),
    makeAccount(household, 'Inactiva', '0', 'USD', false),
    makeAccount(household, 'Extranjera', '100', 'EUR'),
    makeAccount(external, 'Externa', '900'),
  ]);
  category = await prisma.category.create({
    data: { householdId: household.id, name: 'Alimentación', categoryType: 2 },
  });
  await prisma.budget.create({
    data: {
      householdId: household.id,
      categoryId: category.id,
      monthStart: new Date('2026-12-01T00:00:00Z'),
      amount: '200',
    },
  });
  actor = {
    householdId: household.id,
    userId: user.id,
    ipAddress: '127.0.0.1',
    userAgent: 'node-test',
  };
});

after(async () => {
  if (user) {
    await prisma.$executeRawUnsafe('ALTER TABLE "transactions" DISABLE TRIGGER USER');
    try {
      await prisma.household.deleteMany({ where: { createdBy: user.id } });
      await prisma.user.delete({ where: { id: user.id } });
    } finally {
      await prisma.$executeRawUnsafe('ALTER TABLE "transactions" ENABLE TRIGGER USER');
    }
  }
  await prisma.$disconnect();
});

test('rechaza cuentas ajenas, inactivas, iguales o de otra moneda y no deja filas', async () => {
  const options = await transfers.listTransferAccounts(household);
  assert.deepEqual(
    new Set(options.map((a) => a.id)),
    new Set([source.id.toString(), destination.id.toString()]),
  );
  for (const invalid of [source, inactive, foreign, externalAccount]) {
    await assert.rejects(
      transfers.createTransfer(household.id, input({ destinationAccountId: invalid.id }), actor),
      (e) => ['TRANSFER_ACCOUNT_NOT_FOUND', 'TRANSFER_SAME_ACCOUNT'].includes(e.code),
    );
  }
  assert.equal(await prisma.transaction.count({ where: { householdId: household.id } }), 0);
});

test('la restricción diferida de PostgreSQL rechaza transferencias entre monedas distintas', async () => {
  const group = randomUUID();
  const base = {
    householdId: household.id,
    createdBy: user.id,
    amount: '5',
    description: 'Prueba moneda',
    transactionDate: date,
    transferGroupId: group,
    categoryId: null,
  };
  await assert.rejects(
    prisma.transaction.createMany({
      data: [
        { ...base, accountId: source.id, transactionType: 3 },
        { ...base, accountId: foreign.id, transactionType: 4 },
      ],
    }),
  );
  assert.equal(
    await prisma.transaction.count({
      where: { householdId: household.id, transferGroupId: group },
    }),
    0,
  );
});

test('creación y anulación concurrentes conservan saldos, presupuesto e historial', async () => {
  const original = input();
  const [first, retry] = await Promise.all([
    transfers.createTransfer(household.id, original, actor),
    transfers.createTransfer(household.id, original, actor),
  ]);
  assert.equal(first.id, retry.id);
  const where = { householdId: household.id, transferGroupId: first.id };
  const rows = await prisma.transaction.findMany({ where, orderBy: { transactionType: 'asc' } });
  assert.equal(rows.length, 2);
  assert.deepEqual(
    rows.map((row) => [row.transactionType, row.amount.toFixed(2), row.accountId, row.categoryId]),
    [
      [3, '125.50', source.id, null],
      [4, '125.50', destination.id, null],
    ],
  );
  assert.equal(rows[0].idempotencyKey, original.idempotencyKey);
  assert.equal(rows[1].idempotencyKey, null);
  const auditWhere = {
    householdId: household.id,
    entityType: AUDIT_ENTITY_TYPES.TRANSACTION,
    entityId: { in: rows.map((row) => row.id) },
  };
  assert.equal(
    await prisma.auditLog.count({ where: { ...auditWhere, action: AUDIT_ACTIONS.CREATE } }),
    2,
  );
  await assert.rejects(
    transfers.createTransfer(household.id, { ...original, amount: '120' }, actor),
    (e) => e.code === 'IDEMPOTENCY_CONFLICT',
  );
  await assert.rejects(
    transactions.requireTransaction(household.id, rows[0].id),
    (e) => e.code === 'TRANSACTION_NOT_FOUND',
  );
  await assert.rejects(
    transfers.requireTransfer(external.id, first.id),
    (e) => e.code === 'TRANSFER_NOT_FOUND',
  );
  await assert.rejects(
    transfers.voidTransfer(external.id, first.id, { ...actor, householdId: external.id }),
    (e) => e.code === 'TRANSFER_NOT_FOUND',
  );
  assert.equal((await transfers.listTransfers(external.id, 1)).total, 0);
  assert.equal((await transfers.listTransfers(household.id, 1)).total, 1);
  const getBalances = async () =>
    Object.fromEntries(
      (await accounts.listAccounts(household.id, now)).map((a) => [a.name, a.currentBalance]),
    );
  assert.deepEqual(await getBalances(), {
    Origen: '374.50',
    Destino: '225.50',
    Inactiva: '0.00',
    Extranjera: '100.00',
  });
  const dashboard = await getDashboardData(household, now);
  assert.equal(dashboard.balance, '600.00');
  assert.equal(dashboard.income, '0.00');
  assert.equal(dashboard.expense, '0.00');
  assert.equal(dashboard.budgetProgress[0].spent, '0.00');
  assert.equal(dashboard.recentTransactions.length, 1);
  assert.equal(dashboard.recentTransactions[0].destinationName, 'Destino');
  assert.equal(dashboard.monthlySeries.at(-1).income, '0.00');
  assert.equal(dashboard.monthlySeries.at(-1).expense, '0.00');
  await Promise.all([
    transfers.voidTransfer(household.id, first.id, actor),
    transfers.voidTransfer(household.id, first.id, actor),
  ]);
  const voided = await prisma.transaction.findMany({ where });
  assert.ok(voided.every((row) => row.status === 2 && row.deletedAt));
  assert.equal(voided[0].deletedAt.getTime(), voided[1].deletedAt.getTime());
  assert.equal(
    await prisma.auditLog.count({ where: { ...auditWhere, action: AUDIT_ACTIONS.VOID } }),
    2,
  );
  assert.equal(
    (await transfers.createTransfer(household.id, original, actor)).statusLabel,
    'Anulada',
  );
  assert.deepEqual(await getBalances(), {
    Origen: '500.00',
    Destino: '100.00',
    Inactiva: '0.00',
    Extranjera: '100.00',
  });
  const after = await getDashboardData(household, now);
  assert.equal(after.balance, '600.00');
  assert.equal(after.recentTransactions.length, 0);
});

test('si la auditoría falla se revierten ambos movimientos', async () => {
  const data = input();
  await assert.rejects(
    transfers.createTransfer(household.id, data, { ...actor, ipAddress: 'invalid-ip' }),
  );
  assert.equal(
    await prisma.transaction.count({
      where: { householdId: household.id, idempotencyKey: data.idempotencyKey },
    }),
    0,
  );
  assert.equal(
    await prisma.transaction.count({ where: { householdId: household.id, deletedAt: null } }),
    0,
  );
});
