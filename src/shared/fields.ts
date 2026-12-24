// The pages import this file, so it must never import Zod.
export const DOCUMENT_TYPES = [
  'identity-card',
  'passport',
  'residence-permit',
  'proof-of-address',
  'payslip',
  'employment-contract',
  'bank-statement',
  'tax-return',
  'tax-certificate',
  'invoice',
] as const;

export type DocumentType = (typeof DOCUMENT_TYPES)[number];

export const UUID_PATTERN = '[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}';
export const REFERENCE_PATTERN = /^[A-Za-z0-9][A-Za-z0-9 ._/-]*$/;
