const PANAMA_TIME_ZONE = 'America/Panama';

const panamaDateFormatter = new Intl.DateTimeFormat('en', {
  timeZone: PANAMA_TIME_ZONE,
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
});

// Prisma's @db.Date fields use UTC midnight to represent a civil date.
// Resolve the civil date in Panama before creating that UTC representation.
export function financialToday(now = new Date()) {
  const parts = Object.fromEntries(
    panamaDateFormatter.formatToParts(now).map(({ type, value }) => [type, value]),
  );
  return new Date(Date.UTC(Number(parts.year), Number(parts.month) - 1, Number(parts.day)));
}

export function financialDateKey(now = new Date()) {
  return financialToday(now).toISOString().slice(0, 10);
}

export function dateMonthStart(date) {
  return new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), 1));
}
