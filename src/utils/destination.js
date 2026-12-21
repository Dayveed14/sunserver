import { HttpError } from '../lib/httpError.js';

// Where an order goes: what the customer typed, or else the address saved on their account.
export const destinationOf = (user, d) => {
  if (d) return { name: d.name ?? user.fullName, phone: d.phone ?? user.phone, line: d.line, state: d.state, areaId: d.areaId };
  if (!user.address?.line) throw new HttpError(400, 'VALIDATION_ERROR', 'Add a delivery address to your profile or choose another location.');
  return { name: user.fullName, phone: user.phone, line: user.address.line, state: user.address.state, areaId: user.address.areaId };
};
