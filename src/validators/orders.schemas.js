import { z } from 'zod';
import { findArea } from '../utils/areas.js';
import { phone as phoneSchema } from './auth.schemas.js';

const item = z.object({
  kind: z.enum(['product', 'deal']),
  id: z.number().int().positive(),
  qty: z.number().int().min(1, 'Quantity must be at least 1').max(20, 'You can order up to 20 of one item'),
});

// Where the order goes. Name and phone default to the signed-in customer's own, except when the order is for another state:
// then it is for someone else, and the receiver's name and phone are required before paying (see utils/destination.js).
export const destination = z
  .object({
    name: z.string().trim().min(2).max(120).optional(),
    phone: phoneSchema.optional(), // 0803 123 4567 or +234803... both work, and are stored as +234803...
    line: z.string().trim().min(6, 'Enter the street address').max(200),
    state: z.enum(['lagos', 'abuja'], { errorMap: () => ({ message: 'Choose Lagos or Abuja' }) }),
    areaId: z.string().min(1, 'Choose an area'),
  })
  .superRefine((d, ctx) => {
    if (!findArea(d.state, d.areaId)) ctx.addIssue({ code: 'custom', path: ['areaId'], message: 'Choose an area in the selected state' });
  });

export const cartSchema = z.object({
  items: z.array(item).min(1, 'Your cart is empty').max(30, 'Too many items in one order'),
  destination: destination.optional(), // omitted = the customer's saved address
  termsVersion: z.string().trim().max(20).optional(), // required to pay: the Terms version the customer ticked
});

export const requestPaySchema = z.object({ destination: destination.optional(), termsVersion: z.string().trim().max(20).optional(), autoChargeConsent: z.boolean().optional() });

export const verifySchema = z.object({ reference: z.string().trim().min(6).max(80) });
export const noteSchema = z.object({ note: z.string().trim().max(300).optional() });
export const dispatchSchema = z.object({ t: z.string().min(10).max(200) });
