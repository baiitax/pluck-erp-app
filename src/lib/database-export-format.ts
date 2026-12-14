export const EXPORT_DATASETS = {
  products: 'Products',
  suppliers: 'Suppliers',
  customers: 'Customers',
  stockPurchases: 'Stock purchases',
  purchaseOrders: 'Purchase orders',
  expenses: 'Expenses',
  payables: 'Corporate payables',
} as const;

export type ExportDataset = keyof typeof EXPORT_DATASETS;
export function isExportDataset(value: string): value is ExportDataset {
  return Object.prototype.hasOwnProperty.call(EXPORT_DATASETS, value);
}

// Spreadsheet formula protection. All cells, including numbers, are quoted;
// financial decimals remain strings, never converted to floating point.
export function csvCell(value: unknown): string {
  let text = value === null || value === undefined ? '' : typeof value === 'object' ? JSON.stringify(value) : String(value);
  if (/^[\s\u0000-\u001f]*[=+\-@]/.test(text) || /^[\t\r\n]/.test(text)) text = `'${text}`;
  return `"${text.replace(/"/g, '""')}"`;
}

export function toCsv(rows: Record<string, unknown>[]): string {
  const first = rows[0];
  if (!first) return '';
  const fields = Object.keys(first);
  return `${fields.map(csvCell).join(',')}\r\n${rows.map((row) => fields.map((field) => csvCell(row[field])).join(',')).join('\r\n')}\r\n`;
}
