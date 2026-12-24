// Made-up files for the demo: ASCII, under 300 bytes, and marked as samples on the first line.
import type { DocumentType } from '../../../shared/fields';

export interface Sample {
  name: string;
  type: string;
  documentType: DocumentType;
  text: string;
}

const text = (...lines: string[]) => ['SAMPLE - MADE-UP DATA', ...lines, ''].join('\n');

export const SAMPLES: [Sample, Sample, Sample] = [
  {
    name: 'sample-payslip.txt',
    type: 'text/plain',
    documentType: 'payslip',
    text: text('Employer: Sample Bakery Ltd', 'Employee: Alex Example', 'Month: November 2026', 'Net pay: EUR 2,140.00'),
  },
  {
    name: 'sample-proof-of-address.txt',
    type: 'text/plain',
    documentType: 'proof-of-address',
    text: text('Sample Water Company', 'Alex Example', '1 Example Street, 00000 Sampletown', 'Date: 3 November 2026'),
  },
  {
    name: 'sample-invoice.csv',
    type: 'text/csv',
    documentType: 'invoice',
    text: text('item,quantity,price_eur', 'Consulting hour,3,80.00', 'Printed report,1,25.00', 'Total,,265.00'),
  },
];
