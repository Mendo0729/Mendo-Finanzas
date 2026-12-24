import assert from 'node:assert/strict';
import { after, test } from 'node:test';

import { prisma } from '../src/config/database.js';
import { getDashboardData } from '../src/modules/home/home.service.js';
import { getBudgetOverview } from '../src/modules/budgets/budget.service.js';
import * as accountService from '../src/modules/accounts/account.service.js';
import * as householdService from '../src/modules/households/household.service.js';
import * as transactionService from '../src/modules/transactions/transaction.service.js';

const email = `dashboard-finance-${Date.now()}@test.local`;
const date = (day) => new Date(`${day}T00:00:00.000Z`);

after(async () => {
  const user = await prisma.user.findUnique({ where: { email } });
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

test('dashboard y presupuestos respetan moneda, espacio, día local, saldo archivado y categorías', async () => {
  const user = await prisma.user.create({
    data: { name: 'Dashboard integridad', email, passwordHash: 'TEST_ONLY_HASH' },
  });
  const [household, external] = await Promise.all(
    ['Principal', 'Externo'].map((name) =>
      prisma.household.create({ data: { name, createdBy: user.id, currency: 'USD' } }),
    ),
  );
  await prisma.householdMember.createMany({
    data: [household, external].map(({ id }) => ({ householdId: id, userId: user.id, role: 1 })),
  });

  const [active, archived, foreign, externalAccount] = await Promise.all([
    prisma.account.create({
      data: {
        householdId: household.id,
        name: 'Activa',
        accountType: 2,
        initialBalance: '100',
        currency: 'USD',
      },
    }),
    prisma.account.create({
      data: {
        householdId: household.id,
        name: 'Archivada',
        accountType: 2,
        initialBalance: '50',
        currency: 'USD',
        active: false,
      },
    }),
    prisma.account.create({
      data: {
        householdId: household.id,
        name: 'Euros',
        accountType: 2,
        initialBalance: '100',
        currency: 'EUR',
      },
    }),
    prisma.account.create({
      data: {
        householdId: external.id,
        name: 'Cuenta externa',
        accountType: 2,
        initialBalance: '9000',
        currency: 'USD',
      },
    }),
  ]);
  const income = await prisma.category.create({
    data: { householdId: household.id, name: 'Salario', categoryType: 1 },
  });
  const categories = await Promise.all(
    Array.from({ length: 6 }, (_, index) =>
      prisma.category.create({
        data: { householdId: household.id, name: `Categoría ${index + 1}`, categoryType: 2 },
      }),
    ),
  );
  const externalCategory = await prisma.category.create({
    data: { householdId: external.id, name: 'Externa', categoryType: 2 },
  });
  const movement = (account, category, amount, day) => ({
    householdId: account.householdId,
    accountId: account.id,
    categoryId: category.id,
    createdBy: user.id,
    transactionType: category.categoryType,
    amount: String(amount),
    transactionDate: date(day),
    description: `${account.name} - ${category.name}`,
    status: 1,
  });
  await prisma.transaction.createMany({
    data: [
      movement(active, income, 200, '2026-12-22'),
      ...categories.map((category, index) => movement(active, category, 6 - index, '2026-12-22')),
      movement(archived, categories[0], 10, '2026-11-22'),
      movement(foreign, income, 400, '2026-12-23'),
      movement(foreign, categories[0], 20, '2026-12-23'),
      movement(active, income, 999, '2026-12-24'),
      movement(active, categories[0], 40, '2026-12-24'),
      movement(externalAccount, externalCategory, 1000, '2026-12-23'),
    ],
  });

  await prisma.budget.create({
    data: {
      householdId: household.id,
      categoryId: categories[0].id,
      monthStart: date('2026-12-01'),
      amount: '100',
    },
  });

  const now = new Date('2026-12-24T00:30:00Z');
  const dashboard = await getDashboardData(household, now);
  assert.equal(dashboard.asOfDate, '2026-12-23');
  assert.equal(dashboard.balance, '319.00');
  assert.equal(dashboard.income, '200.00');
  assert.equal(dashboard.expense, '21.00');
  assert.equal(dashboard.netFlow, '179.00');
  assert.equal(dashboard.savingsRate, 90);
  assert.equal(dashboard.accountCount, 2);
  assert.deepEqual(dashboard.otherCurrencies, ['EUR']);
  assert.equal(dashboard.monthlySeries.at(-1).income, '200.00');
  assert.equal(dashboard.categoryExpenses.length, 5);
  assert.equal(dashboard.categoryExpenses.at(-1).name, 'Otras categorías');
  assert.equal(dashboard.categoryExpenses.at(-1).amount, '3.00');
  assert.equal(dashboard.budgetProgress[0].spent, '6.00');
  assert.ok(dashboard.recentTransactions.some((item) => item.account.currency === 'EUR'));
  assert.ok(
    dashboard.recentTransactions.every((item) => item.transactionDate <= date('2026-12-23')),
  );

  const externalDashboard = await getDashboardData(external, now);
  assert.equal(externalDashboard.netFlow, '-1000.00');
  assert.equal(externalDashboard.savingsRate, null);
  assert.equal(externalDashboard.accountCount, 1);

  const overview = await getBudgetOverview(household.id, null, now);
  assert.deepEqual(overview.otherCurrencies, ['EUR']);
  assert.equal(overview.month, '2026-12');
  assert.equal(overview.summary.totalSpent, '6.00');

  const actor = {
    userId: user.id,
    householdId: household.id,
    ipAddress: '127.0.0.1',
    userAgent: 'node-test',
  };
  const accountData = {
    name: 'Cuenta nueva',
    accountType: 2,
    currency: 'EUR',
    initialBalance: '0',
    creditLimit: null,
    closingDay: null,
    paymentDay: null,
  };
  await assert.rejects(
    accountService.createAccount(household.id, accountData, actor),
    (error) => error.code === 'ACCOUNT_CURRENCY_MISMATCH',
  );
  await assert.rejects(
    accountService.updateAccount(household.id, active.id, accountData, actor),
    (error) => error.code === 'ACCOUNT_CURRENCY_LOCKED',
  );
  await assert.rejects(
    householdService.updateHousehold(
      user.id,
      household.id.toString(),
      { name: household.name, currency: 'EUR' },
      actor,
    ),
    (error) => error.code === 'HOUSEHOLD_CURRENCY_LOCKED',
  );
  await assert.rejects(
    transactionService.createTransaction(
      household.id,
      {
        ...movement(foreign, income, 10, '2026-12-23'),
        notes: null,
      },
      actor,
    ),
    (error) => error.code === 'TRANSACTION_ACCOUNT_NOT_FOUND',
  );
  const foreignTransaction = await prisma.transaction.findFirstOrThrow({
    where: { householdId: household.id, accountId: foreign.id, categoryId: income.id },
  });
  await assert.rejects(
    transactionService.updateTransaction(
      household.id,
      foreignTransaction.id,
      {
        ...movement(active, income, 10, '2026-12-23'),
        notes: null,
      },
      actor,
    ),
    (error) => error.code === 'TRANSACTION_CURRENCY_LOCKED',
  );
  const newAccount = await accountService.createAccount(
    household.id,
    { ...accountData, currency: 'USD' },
    actor,
  );
  assert.equal(newAccount.currency, 'USD');
  const updatedSpace = await householdService.updateHousehold(
    user.id,
    household.id.toString(),
    { name: 'Principal actualizado', currency: 'USD' },
    actor,
  );
  assert.equal(updatedSpace.name, 'Principal actualizado');
});
