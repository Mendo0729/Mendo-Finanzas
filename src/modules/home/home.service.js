import { Prisma } from '@prisma/client';

import { prisma } from '../../config/database.js';
import { dateMonthStart, financialToday } from '../../core/utils/financial-date.js';

const TRANSACTION_TYPE = Object.freeze({
  INCOME: 1,
  EXPENSE: 2,
  TRANSFER_OUT: 3,
  TRANSFER_IN: 4,
});

const TRANSACTION_STATUS_CONFIRMED = 1;

function addMonths(date, amount) {
  return new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth() + amount, 1));
}

function decimal(value = 0) {
  return new Prisma.Decimal(value ?? 0);
}

function percentageChange(current, previous) {
  if (previous.isZero()) {
    return null;
  }

  return current
    .minus(previous)
    .dividedBy(previous.abs())
    .times(100)
    .toDecimalPlaces(0, Prisma.Decimal.ROUND_HALF_UP)
    .toNumber();
}

function buildMonthlySeries(transactions, startDate, monthCount = 12, locale = 'es-PA') {
  const months = Array.from({ length: monthCount }, (_, index) => addMonths(startDate, index));
  const entries = new Map(
    months.map((date) => [
      `${date.getUTCFullYear()}-${date.getUTCMonth()}`,
      { income: decimal(0), expense: decimal(0) },
    ]),
  );

  for (const transaction of transactions) {
    const date = new Date(transaction.transactionDate);
    const key = `${date.getUTCFullYear()}-${date.getUTCMonth()}`;
    const entry = entries.get(key);

    if (!entry) continue;

    if (transaction.transactionType === TRANSACTION_TYPE.INCOME) {
      entry.income = entry.income.plus(transaction.amount);
    }

    if (transaction.transactionType === TRANSACTION_TYPE.EXPENSE) {
      entry.expense = entry.expense.plus(transaction.amount);
    }
  }

  return months.map((date) => {
    const key = `${date.getUTCFullYear()}-${date.getUTCMonth()}`;
    const values = entries.get(key);

    return {
      label: new Intl.DateTimeFormat(locale, { month: 'short', timeZone: 'UTC' })
        .format(date)
        .replace('.', ''),
      year: date.getUTCFullYear(),
      income: values.income.toFixed(2),
      expense: values.expense.toFixed(2),
    };
  });
}

export async function getDashboardData(household, now = new Date()) {
  const today = financialToday(now);
  const currentMonthStart = dateMonthStart(today);
  const previousMonthStart = addMonths(currentMonthStart, -1);
  const historyStart = addMonths(currentMonthStart, -11);

  const baseTransactionFilter = {
    householdId: household.id,
    status: TRANSACTION_STATUS_CONFIRMED,
    deletedAt: null,
  };
  // Monetary aggregates are expressed in the space's base currency. Never add
  // amounts from accounts in another currency without an exchange-rate model.
  const monetaryFilter = { ...baseTransactionFilter, account: { currency: household.currency } };
  const currentPeriod = { gte: currentMonthStart, lte: today };

  const [
    accounts,
    currentTotals,
    previousTotals,
    historyTransactions,
    recentTransactions,
    budgets,
  ] = await Promise.all([
    prisma.account.findMany({
      where: { householdId: household.id },
      select: { id: true, initialBalance: true, currency: true },
    }),
    prisma.transaction.groupBy({
      by: ['transactionType'],
      where: {
        ...monetaryFilter,
        transactionDate: currentPeriod,
        transactionType: { in: [TRANSACTION_TYPE.INCOME, TRANSACTION_TYPE.EXPENSE] },
      },
      _sum: { amount: true },
    }),
    prisma.transaction.groupBy({
      by: ['transactionType'],
      where: {
        ...monetaryFilter,
        transactionDate: { gte: previousMonthStart, lt: currentMonthStart },
        transactionType: { in: [TRANSACTION_TYPE.INCOME, TRANSACTION_TYPE.EXPENSE] },
      },
      _sum: { amount: true },
    }),
    prisma.transaction.findMany({
      where: {
        ...monetaryFilter,
        transactionDate: { gte: historyStart, lte: today },
        transactionType: { in: [TRANSACTION_TYPE.INCOME, TRANSACTION_TYPE.EXPENSE] },
      },
      select: { transactionType: true, amount: true, transactionDate: true },
    }),
    prisma.transaction.findMany({
      where: {
        ...baseTransactionFilter,
        transactionDate: { lte: today },
        transactionType: {
          in: [TRANSACTION_TYPE.INCOME, TRANSACTION_TYPE.EXPENSE, TRANSACTION_TYPE.TRANSFER_OUT],
        },
      },
      orderBy: [{ transactionDate: 'desc' }, { createdAt: 'desc' }, { id: 'desc' }],
      take: 5,
      select: {
        id: true,
        description: true,
        amount: true,
        transactionType: true,
        transferGroupId: true,
        transactionDate: true,
        category: { select: { name: true, icon: true } },
        account: { select: { name: true, currency: true } },
      },
    }),
    prisma.budget.findMany({
      where: { householdId: household.id, monthStart: currentMonthStart, active: true },
      include: { category: { select: { id: true, name: true, icon: true } } },
      orderBy: { amount: 'desc' },
    }),
  ]);

  const recentTransferGroups = recentTransactions.map((row) => row.transferGroupId).filter(Boolean);
  const destinations = recentTransferGroups.length
    ? await prisma.transaction.findMany({
        where: {
          ...baseTransactionFilter,
          transactionType: TRANSACTION_TYPE.TRANSFER_IN,
          transferGroupId: { in: recentTransferGroups },
        },
        select: { transferGroupId: true, account: { select: { name: true } } },
      })
    : [];
  const destinationNames = new Map(
    destinations.map((row) => [row.transferGroupId, row.account.name]),
  );
  const allAccountTransactions = await prisma.transaction.groupBy({
    by: ['accountId', 'transactionType'],
    where: { ...monetaryFilter, transactionDate: { lte: today } },
    _sum: { amount: true },
  });

  const transactionByAccount = new Map();
  for (const row of allAccountTransactions) {
    const current = transactionByAccount.get(row.accountId.toString()) ?? decimal(0);
    const amount = decimal(row._sum.amount);
    const addsBalance = [TRANSACTION_TYPE.INCOME, TRANSACTION_TYPE.TRANSFER_IN].includes(
      row.transactionType,
    );
    transactionByAccount.set(
      row.accountId.toString(),
      addsBalance ? current.plus(amount) : current.minus(amount),
    );
  }

  const baseCurrencyAccounts = accounts.filter(
    (account) => account.currency === household.currency,
  );
  const otherCurrencies = [
    ...new Set(
      accounts
        .filter((account) => account.currency !== household.currency)
        .map((account) => account.currency),
    ),
  ].sort();

  const balance = baseCurrencyAccounts.reduce(
    (total, account) =>
      total.plus(account.initialBalance).plus(transactionByAccount.get(account.id.toString()) ?? 0),
    decimal(0),
  );

  function totalFor(rows, type) {
    return decimal(rows.find((row) => row.transactionType === type)?._sum.amount);
  }

  const income = totalFor(currentTotals, TRANSACTION_TYPE.INCOME);
  const expense = totalFor(currentTotals, TRANSACTION_TYPE.EXPENSE);
  const previousIncome = totalFor(previousTotals, TRANSACTION_TYPE.INCOME);
  const previousExpense = totalFor(previousTotals, TRANSACTION_TYPE.EXPENSE);

  const expenseByCategoryRows = await prisma.transaction.groupBy({
    by: ['categoryId'],
    where: {
      ...monetaryFilter,
      transactionType: TRANSACTION_TYPE.EXPENSE,
      transactionDate: currentPeriod,
    },
    _sum: { amount: true },
    orderBy: { _sum: { amount: 'desc' } },
  });

  const categoryIds = expenseByCategoryRows.map((row) => row.categoryId).filter(Boolean);
  const categories = await prisma.category.findMany({
    where: { id: { in: categoryIds }, householdId: household.id },
    select: { id: true, name: true, icon: true },
  });
  const categoryMap = new Map(categories.map((category) => [category.id.toString(), category]));

  // If more than five categories exist, keep four and group the rest so
  // the chart denominator still represents every expense in the period.
  const visibleCategoryCount = expenseByCategoryRows.length > 5 ? 4 : 5;
  const categoryExpenses = expenseByCategoryRows.slice(0, visibleCategoryCount).map((row) => {
    const category = categoryMap.get(row.categoryId?.toString());

    return {
      name: category?.name ?? 'Sin categoría',
      icon: category?.icon ?? null,
      amount: decimal(row._sum.amount).toFixed(2),
    };
  });
  const remainingCategories = expenseByCategoryRows.slice(visibleCategoryCount);
  if (remainingCategories.length) {
    categoryExpenses.push({
      name: 'Otras categorías',
      icon: null,
      amount: remainingCategories
        .reduce((total, row) => total.plus(decimal(row._sum.amount)), decimal(0))
        .toFixed(2),
    });
  }

  const budgetCategoryIds = budgets.map((budget) => budget.categoryId);
  const budgetExpenses = budgetCategoryIds.length
    ? await prisma.transaction.groupBy({
        by: ['categoryId'],
        where: {
          ...monetaryFilter,
          transactionType: TRANSACTION_TYPE.EXPENSE,
          categoryId: { in: budgetCategoryIds },
          transactionDate: currentPeriod,
        },
        _sum: { amount: true },
      })
    : [];
  const budgetExpenseMap = new Map(
    budgetExpenses.map((row) => [row.categoryId.toString(), decimal(row._sum.amount)]),
  );

  const budgetProgress = budgets
    .map((budget) => {
      const spent = budgetExpenseMap.get(budget.categoryId.toString()) ?? decimal(0);
      const limit = decimal(budget.amount);
      const percentage = limit.isZero()
        ? 0
        : spent
            .times(100)
            .dividedBy(limit)
            .toDecimalPlaces(0, Prisma.Decimal.ROUND_HALF_UP)
            .toNumber();
      return {
        name: budget.category.name,
        icon: budget.category.icon,
        spent: spent.toFixed(2),
        limit: limit.toFixed(2),
        percentage,
      };
    })
    .sort((a, b) => b.percentage - a.percentage);

  return {
    currency: household.currency,
    otherCurrencies,
    asOfDate: today.toISOString().slice(0, 10),
    balance: balance.toFixed(2),
    income: income.toFixed(2),
    expense: expense.toFixed(2),
    accountCount: baseCurrencyAccounts.length,
    netFlow: income.minus(expense).toFixed(2),
    savingsRate: income.isZero()
      ? null
      : income
          .minus(expense)
          .dividedBy(income)
          .times(100)
          .toDecimalPlaces(0, Prisma.Decimal.ROUND_HALF_UP)
          .toNumber(),
    incomeChange: percentageChange(income, previousIncome),
    expenseChange: percentageChange(expense, previousExpense),
    monthlySeries: buildMonthlySeries(historyTransactions, historyStart, 12),
    categoryExpenses,
    recentTransactions: recentTransactions.map((row) => ({
      ...row,
      destinationName: destinationNames.get(row.transferGroupId) ?? null,
    })),
    budgetProgress,
    budgetAlert: budgetProgress.find((budget) => budget.percentage >= 80) ?? null,
  };
}
