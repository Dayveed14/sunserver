// The version of the Purchase & Payment Terms the customer ticked "I agree" to. Change it whenever the Terms page
// changes in a way customers must re-accept; the client sends it with every checkout and the server stores it on the order.
// Keep in step with src/lib/terms.js in the client.
export const TERMS_VERSION = '2026-12-20';
export const REQUEST_PAYMENT_HOURS = 48; // how long a vendor's payment link stays open
