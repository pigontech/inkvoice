/** Whether a typed "Next number" is one the server takes. */
export const isSequence = (value: string): boolean => /^\d{1,9}$/.test(value) && Number(value) >= 1;

/** Whether a number pattern counts each customer on their own: {CUSTOMER} comes before {SEQ}. */
export const countsPerCustomer = (pattern: string): boolean =>
  /\{CUSTOMER\}.*\{SEQ\d*\}/.test(pattern);
