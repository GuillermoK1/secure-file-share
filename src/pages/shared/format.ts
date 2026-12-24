import type { DocumentType } from '../../shared/fields';

const MB = 1024 * 1024;
const day = new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'long', year: 'numeric' });
const time = new Intl.DateTimeFormat('en-GB', { hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });

/** Such as "31 December 2026, 14:30", in the reader's own time zone. */
export function formatDate(at: number): string {
  return `${day.format(at)}, ${time.format(at)}`;
}

const seconds = new Intl.DateTimeFormat('en-GB', { timeStyle: 'medium', hourCycle: 'h23' });

/** With seconds, so that each update of a list shows a new time. */
export const formatTime = (at: number) => seconds.format(at);

export function formatSize(bytes: number): string {
  if (bytes > 0 && bytes < MB / 10) return 'less than 0.1 MB';
  return `${Math.round((bytes / MB) * 10) / 10} MB`;
}

export const countFiles = (count: number) => `${count} ${count === 1 ? 'file' : 'files'}`;

export const DOCUMENT_LABELS: Record<DocumentType, string> = {
  'identity-card': 'Identity card',
  passport: 'Passport',
  'residence-permit': 'Residence permit',
  'proof-of-address': 'Proof of address',
  payslip: 'Payslip',
  'employment-contract': 'Employment contract',
  'bank-statement': 'Bank statement',
  'tax-return': 'Tax return',
  'tax-certificate': 'Tax certificate',
  invoice: 'Invoice',
};
