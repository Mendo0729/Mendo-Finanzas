document.documentElement.classList.add('js-enabled');

function formatCurrency(value, currency, signed = false) {
  return new Intl.NumberFormat('es-PA', {
    style: 'currency',
    currency,
    minimumFractionDigits: 2,
    signDisplay: signed ? 'exceptZero' : 'auto',
  }).format(Number(value));
}

function initializeCurrencyValues() {
  document.querySelectorAll('[data-currency-value]').forEach((element) => {
    element.textContent = formatCurrency(
      element.dataset.currencyValue,
      element.dataset.currency || 'USD',
      element.hasAttribute('data-currency-signed'),
    );
  });
}

function initializeSidebar() {
  const toggle = document.querySelector('[data-sidebar-toggle]');
  const closeTargets = document.querySelectorAll('[data-sidebar-close]');

  if (!toggle) return;

  const setOpen = (open) => {
    document.body.classList.toggle('is-sidebar-open', open);
    toggle.setAttribute('aria-expanded', String(open));
  };

  toggle.addEventListener('click', () => {
    setOpen(!document.body.classList.contains('is-sidebar-open'));
  });

  closeTargets.forEach((element) => element.addEventListener('click', () => setOpen(false)));

  document.addEventListener('keydown', (event) => {
    if (event.key === 'Escape') setOpen(false);
  });
}

function initializeBarChart() {
  const chart = document.querySelector('[data-monthly-series]');
  if (!chart) return;

  const fullSeries = JSON.parse(chart.dataset.monthlySeries || '[]');
  const currency = chart.dataset.currency || 'USD';
  const defaultPeriod = Number(chart.dataset.defaultPeriod || 6);
  const periodLabel = document.querySelector('[data-chart-period-label]');
  const periodButtons = [...document.querySelectorAll('[data-chart-period]')];
  const scrollContainer = chart.closest('.mf-bar-chart-scroll');
  const allowedPeriods = new Set([3, 6, 12]);

  const render = (requestedPeriod) => {
    const period = allowedPeriods.has(Number(requestedPeriod)) ? Number(requestedPeriod) : 6;
    const series = fullSeries.slice(-period);
    const maximumValue = Math.max(
      1,
      ...series.flatMap((item) => [Number(item.income), Number(item.expense)]),
    );

    const magnitude = 10 ** Math.floor(Math.log10(maximumValue / 3));
    const step = Math.ceil(maximumValue / (3 * magnitude)) * magnitude;
    const maximum = step * 3;

    chart.replaceChildren();
    chart.dataset.period = String(period);
    chart.style.setProperty('--mf-chart-columns', String(period));
    chart.style.setProperty(
      '--mf-chart-min-width',
      period === 12 ? '720px' : period === 6 ? '340px' : '240px',
    );

    const axis = document.createElement('div');
    axis.className = 'mf-chart-axis';
    axis.setAttribute('aria-hidden', 'true');
    const axisFormat = new Intl.NumberFormat('es-PA', {
      style: 'currency',
      currency,
      notation: 'compact',
      maximumFractionDigits: 2,
    });
    for (let index = 3; index >= 0; index--) {
      const tick = document.createElement('span');
      tick.textContent = axisFormat.format(step * index);
      axis.append(tick);
    }
    const plot = document.createElement('div');
    plot.className = 'mf-chart-plot';
    const grid = document.createElement('div');
    grid.className = 'mf-chart-grid';
    grid.setAttribute('aria-hidden', 'true');
    for (let index = 0; index < 4; index++) {
      grid.append(document.createElement('i'));
    }
    plot.append(grid);
    chart.append(axis, plot);

    for (const item of series) {
      const group = document.createElement('div');
      group.className = 'mf-bar-group';

      const incomeValue = Number(item.income);
      const expenseValue = Number(item.expense);
      const periodName = item.year ? `${item.label} ${item.year}` : item.label;

      const income = document.createElement('div');
      income.className = 'mf-bar mf-bar--income';
      income.style.height = `${Math.max(0, (incomeValue / maximum) * 100)}%`;
      income.title = `${periodName}: ingresos ${formatCurrency(incomeValue, currency)}`;

      const expense = document.createElement('div');
      expense.className = 'mf-bar mf-bar--expense';
      expense.style.height = `${Math.max(0, (expenseValue / maximum) * 100)}%`;
      expense.title = `${periodName}: gastos ${formatCurrency(expenseValue, currency)}`;

      const label = document.createElement('span');
      label.className = 'mf-bar-label';
      label.textContent = item.label;
      label.title = periodName;

      group.setAttribute('role', 'img');
      group.setAttribute(
        'aria-label',
        `${periodName}: ingresos ${formatCurrency(incomeValue, currency)}, gastos ${formatCurrency(expenseValue, currency)}`,
      );
      group.append(income, expense, label);
      plot.append(group);
    }

    if (periodLabel) {
      periodLabel.textContent = `${period} meses`;
    }

    periodButtons.forEach((button) => {
      const selected = Number(button.dataset.chartPeriod) === period;
      button.classList.toggle('is-active', selected);
      button.setAttribute('aria-pressed', String(selected));
    });

    if (scrollContainer) {
      requestAnimationFrame(() => {
        scrollContainer.scrollLeft = scrollContainer.scrollWidth;
      });
    }
  };

  periodButtons.forEach((button) => {
    button.addEventListener('click', () => render(button.dataset.chartPeriod));
  });

  render(defaultPeriod);
}

function initializeTransactionPeriod() {
  const period = document.querySelector('[data-transaction-period]');
  if (!period) return;

  const form = period.closest('form');
  const from = form.querySelector('[name="fromDate"]');
  const to = form.querySelector('[name="toDate"]');
  const details = form.querySelector('.mf-movement-advanced');
  const presets = {
    all: ['', ''],
    current: [period.dataset.currentStart, period.dataset.currentEnd],
    previous: [period.dataset.previousStart, period.dataset.previousEnd],
  };

  period.addEventListener('change', () => {
    if (period.value === 'custom') {
      details.open = true;
      from.focus();
    } else {
      [from.value, to.value] = presets[period.value];
    }
  });

  const updateSelectedPeriod = () => {
    const matchingPreset = Object.entries(presets).find(
      ([, [start, end]]) => from.value === start && to.value === end,
    );
    period.value = matchingPreset?.[0] ?? 'custom';
  };
  from.addEventListener('change', updateSelectedPeriod);
  to.addEventListener('change', updateSelectedPeriod);
}

function initializeCategoryChart() {
  const chart = document.querySelector('[data-category-expenses]');
  if (!chart) return;

  const categories = JSON.parse(chart.dataset.categoryExpenses || '[]');
  const total = categories.reduce((sum, item) => sum + Number(item.amount), 0);
  const donut = chart.querySelector('.mf-donut');
  const list = chart.querySelector('.mf-category-list');
  const palette = ['#0b6b4f', '#658c83', '#a9b4c6', '#a66200', '#526076'];

  let cursor = 0;
  const gradientParts = categories.map((item, index) => {
    const percentage = total > 0 ? (Number(item.amount) / total) * 100 : 0;
    const start = cursor;
    cursor += percentage;
    return `${palette[index % palette.length]} ${start}% ${cursor}%`;
  });

  if (gradientParts.length) donut.style.background = `conic-gradient(${gradientParts.join(',')})`;

  categories.forEach((item, index) => {
    const percentage = total > 0 ? Math.round((Number(item.amount) / total) * 100) : 0;
    const row = document.createElement('li');
    const marker = document.createElement('i');
    const name = document.createElement('span');
    const amount = document.createElement('strong');

    marker.style.background = palette[index % palette.length];
    name.textContent = `${item.name ?? 'Sin categoría'} · ${percentage}%`;
    amount.textContent = formatCurrency(item.amount, chart.dataset.currency || 'USD');
    row.append(marker, name, amount);
    list.append(row);
  });
}

initializeCurrencyValues();
initializeSidebar();
initializeBarChart();
initializeCategoryChart();
initializeTransactionPeriod();
