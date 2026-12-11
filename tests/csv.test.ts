import test from 'node:test';
import assert from 'node:assert/strict';
import { buildAuditCsv, csvCell } from '../src/lib/csv.ts';

test('csvCell neutralizes spreadsheet formula prefixes including leading whitespace and BOM', () => {
  assert.equal(csvCell('=cmd|"/C calc"!A0'), '"\'=cmd|""/C calc""!A0"');
  assert.equal(csvCell('+SUM(A1:A2)'), '"\'+SUM(A1:A2)"');
  assert.equal(csvCell('-1+1'), '"\'-1+1"');
  assert.equal(csvCell('@HYPERLINK("https://evil.test")'), '"\'@HYPERLINK(""https://evil.test"")"');
  assert.equal(csvCell('\t=1+1'), '"\'\t=1+1"');
  assert.equal(csvCell('\r=1+1'), '"\'\r=1+1"');
  assert.equal(csvCell('\n=1+1'), '"\'\n=1+1"');
  assert.equal(csvCell('\uFEFF =1+1'), '"\'\uFEFF =1+1"');
  assert.equal(csvCell('normal-report.pdf'), '"normal-report.pdf"');
});

test('buildAuditCsv serializes only provided filtered entries and neutralizes formulas in text columns', () => {
  const csv = buildAuditCsv([
    {
      seq: 7,
      createdAt: '2026-12-11T12:00:00.000Z',
      action: 'UPLOAD',
      actorId: '11111111-1111-4111-8111-111111111111',
      actorEmail: 'alice@trustvault.test',
      documentId: '22222222-2222-4222-8222-222222222222',
      documentFilename: '=HYPERLINK("http://example.invalid","click").txt',
      hash: 'abc123',
      prevHash: 'def456',
    },
  ]);

  const lines = csv.split('\r\n');
  assert.equal(lines.length, 2);
  assert.ok(lines[1].includes('"\'=HYPERLINK(""http://example.invalid"",""click"").txt"'));
});
