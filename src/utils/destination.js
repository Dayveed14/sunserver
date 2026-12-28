import { HttpError } from '../lib/httpError.js';

// Where an order goes: what the customer typed, or else the address saved on their account.
// An order for a state other than the customer's own is for somebody else (Abuja ordering for Lagos, or the reverse), so before
// paying we need that person's name and phone: the rider calls them, not the buyer. Quotes do not need them yet.
export const destinationOf = (user, d, { forPayment = false } = {}) => {
  if (d) {
    const forSomeoneElse = Boolean(user.address?.state) && d.state !== user.address.state;
    if (forPayment && forSomeoneElse && (!d.name || !d.phone)) {
      throw new HttpError(400, 'VALIDATION_ERROR', 'This order is going to another state. Enter the name and phone number of the person who will receive it.', {
        fields: { 'destination.name': d.name ? undefined : 'Enter the name of the person receiving it', 'destination.phone': d.phone ? undefined : 'Enter their phone number' },
      });
    }
    return { name: d.name ?? user.fullName, phone: d.phone ?? user.phone, line: d.line, state: d.state, areaId: d.areaId };
  }
  if (!user.address?.line) throw new HttpError(400, 'VALIDATION_ERROR', 'Add a delivery address to your profile or choose another location.');
  return { name: user.fullName, phone: user.phone, line: user.address.line, state: user.address.state, areaId: user.address.areaId };
};
