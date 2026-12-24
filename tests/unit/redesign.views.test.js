import assert from 'node:assert/strict';
import { test } from 'node:test';
import ejs from 'ejs';

import {
  TRANSACTION_SORT_OPTIONS,
  TRANSACTION_TYPE_OPTIONS,
} from '../../src/modules/transactions/transaction.constants.js';

const context = {
  currentUser: { name: 'Usuario de prueba' },
  currentHousehold: { name: 'Casa <privada>', currency: 'USD' },
  currentHouseholdRole: { label: 'Propietario' },
  csrfToken: 'fake-test-token',
  householdPermissions: [
    'transactions:view',
    'transactions:manage',
    'accounts:view',
    'budgets:view',
  ],
};

const dashboard = {
  currency: 'USD',
  otherCurrencies: [],
  asOfDate: '2026-12-23',
  balance: '150.00',
  income: '200.00',
  expense: '50.00',
  netFlow: '150.00',
  savingsRate: 75,
  accountCount: 2,
  incomeChange: null,
  expenseChange: null,
  monthlySeries: [],
  categoryExpenses: [],
  budgetProgress: [{ name: 'Comida', percentage: 110, spent: '110.00', limit: '100.00' }],
  recentTransactions: [
    {
      id: '123',
      description: '<script>unsafe</script>',
      transactionDate: new Date('2026-12-23'),
      account: { name: 'Cuenta', currency: 'EUR' },
      transactionType: 2,
      amount: '30.00',
    },
  ],
};

test('dashboard renders real totals, currency tags, budget warnings and permitted links', async () => {
  const html = await ejs.renderFile('src/views/home.ejs', {
    ...context,
    pageTitle: 'Panel financiero',
    dashboard,
  });

  assert.match(html, /Mendo Finanzas/);
  assert.match(html, /Casa &lt;privada&gt; · USD/);
  assert.match(html, /Flujo neto/);
  assert.match(html, /75% de ahorro/);
  assert.match(html, /110% · límite superado/);
  assert.match(html, /href="\/transactions\/123"/);
  assert.match(html, /href="\/transactions\/new"/);
  assert.match(html, /data-currency-value="-30.00" data-currency="EUR"/);
  assert.doesNotMatch(html, /<script>unsafe<\/script>/);
  assert.match(html, /name="_csrf" value="fake-test-token"/);
});

test('dashboard retains an empty state and hides prohibited actions', async () => {
  const html = await ejs.renderFile('src/views/home.ejs', {
    ...context,
    householdPermissions: ['transactions:view'],
    pageTitle: 'Panel financiero',
    dashboard: {
      ...dashboard,
      income: '0.00',
      expense: '0.00',
      netFlow: '0.00',
      savingsRate: null,
      budgetProgress: [],
      recentTransactions: [],
    },
  });

  assert.match(html, /Sin ingresos registrados/);
  assert.match(html, /No hay movimientos registrados todavía/);
  assert.doesNotMatch(html, /href="\/transactions\/new"/);
  assert.doesNotMatch(html, /href="\/accounts"/);
  assert.doesNotMatch(html, /href="\/budgets"/);
});

test('movement table retains all filters, row links, and pagination without write access', async () => {
  const html = await ejs.renderFile('src/views/transactions/index.ejs', {
    ...context,
    householdPermissions: ['transactions:view'],
    pageTitle: 'Movimientos',
    today: '2026-12-23',
    accounts: [{ id: '1', currency: 'USD', name: 'Cuenta' }],
    categories: [],
    transactions: [
      {
        id: '123',
        transactionType: 1,
        transactionDateLabel: '23 dic 2026',
        amount: '50.00',
        description: 'Salario',
        notes: 'Detalle',
        account: { name: 'Cuenta', currency: 'USD' },
      },
    ],
    filters: { accountId: '1', sort: 'date_desc', fromDate: '2026-12-01', toDate: '2026-12-31' },
    hasActiveFilters: true,
    pagination: {
      total: 21,
      currentPage: 1,
      totalPages: 2,
      nextUrl: '/transactions?accountId=1&page=2',
    },
    transactionTypes: TRANSACTION_TYPE_OPTIONS,
    sortOptions: TRANSACTION_SORT_OPTIONS,
  });

  assert.match(html, /<table class="mf-data-table mf-movements-table">/);
  for (const name of [
    'search',
    'fromDate',
    'toDate',
    'accountId',
    'categoryId',
    'transactionType',
    'minAmount',
    'maxAmount',
    'sort',
  ]) {
    assert.ok(html.includes(`name="${name}"`), `Missing filter: ${name}`);
  }
  assert.match(html, /value="current" selected/);
  assert.match(html, /href="\/transactions\/123"/);
  assert.match(html, /href="\/transactions\?accountId=1&amp;page=2"/);
  assert.doesNotMatch(html, /href="\/transactions\/123\/edit"/);
  assert.doesNotMatch(html, /href="\/transactions\/new"/);
});
