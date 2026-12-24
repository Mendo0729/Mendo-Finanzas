import { normalizeEmail } from '../auth/auth.schemas.js';
import { HOUSEHOLD_ROLES } from '../households/household.roles.js';

const MAX_ID = 9_223_372_036_854_775_807n;
const roles = [HOUSEHOLD_ROLES.ADMIN, HOUSEHOLD_ROLES.EDITOR, HOUSEHOLD_ROLES.VIEWER];

function invalid(path, message) {
  const error = new Error(message);
  error.issues = [{ path: [path], message }];
  throw error;
}

function id(value, path) {
  if (typeof value !== 'string' || !/^\d{1,19}$/.test(value)) {
    invalid(path, 'Identificador inválido.');
  }
  const result = BigInt(value);
  if (result <= 0n || result > MAX_ID) invalid(path, 'Identificador inválido.');
  return result;
}

function role(value) {
  if (typeof value !== 'string' || !/^[234]$/.test(value) || !roles.includes(Number(value))) {
    invalid('role', 'Selecciona un rol válido.');
  }
  return Number(value);
}
export const memberIdSchema = { parse: (value) => ({ userId: id(value?.userId, 'userId') }) };
export const invitationIdSchema = {
  parse: (value) => ({ invitationId: id(value?.invitationId, 'invitationId') }),
};
export const memberRoleSchema = { parse: (value) => ({ role: role(value?.role) }) };
export const confirmSchema = {
  parse(value) {
    if (value?.confirm !== 'yes') invalid('confirm', 'Confirma la acción.');
    return {};
  },
};
export const inviteSchema = {
  parse(value) {
    const email = normalizeEmail(value?.email);
    if (email.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
      invalid('email', 'Ingresa un correo electrónico válido.');
    }
    return { email, role: role(value?.role) };
  },
};
