export interface AuditCsvRow {
  seq: number;
  createdAt: string;
  action: string;
  actorId: string | null;
  actorEmail: string | null;
  documentId: string | null;
  documentFilename: string | null;
  hash: string;
  prevHash: string | null;
}

/**
 * Neutralizes spreadsheet formula prefixes (`=`, `+`, `-`, `@`, `\t`, `\r`, `\n`)
 * including leading whitespace or UTF-8 BOM, then RFC-4180 quotes the cell.
 */
export function csvCell(value: string | number | null | undefined): string {
  const raw = String(value ?? '');
  const guarded =
    /^[\s\uFEFF]*[=+\-@]/u.test(raw) || /^[\t\r\n]/u.test(raw) ? `'${raw}` : raw;
  return `"${guarded.replaceAll('"', '""')}"`;
}

export function buildAuditCsv(entries: readonly AuditCsvRow[]): string {
  const header = [
    'Sequence',
    'Timestamp (UTC)',
    'Action',
    'Actor ID',
    'Actor email',
    'Document ID',
    'Document',
    'SHA-256',
    'Previous hash',
  ];
  const rows = entries.map((entry) => [
    entry.seq,
    entry.createdAt,
    entry.action,
    entry.actorId,
    entry.actorEmail,
    entry.documentId,
    entry.documentFilename,
    entry.hash,
    entry.prevHash,
  ]);
  return [header, ...rows].map((row) => row.map(csvCell).join(',')).join('\r\n');
}
