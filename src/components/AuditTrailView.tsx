import React, { useCallback, useEffect, useState } from 'react';
import { ShieldCheck, ShieldAlert, RefreshCw } from 'lucide-react';
import {
  ApiError,
  formatTimestamp,
  listAuditLogs,
  verifyAuditChainApi,
  type AuditLogEntry,
  type AuditVerifyResponse,
} from '../lib/api.ts';

export function AuditTrailView() {
  const [entries, setEntries] = useState<AuditLogEntry[]>([]);
  const [scope, setScope] = useState<'ALL' | 'OWNED'>('OWNED');
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const [verifying, setVerifying] = useState(false);
  const [verifyResult, setVerifyResult] = useState<AuditVerifyResponse | null>(null);
  const [verifyError, setVerifyError] = useState<string | null>(null);

  const loadAudit = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const data = await listAuditLogs();
      setEntries(data.entries);
      setScope(data.scope);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Failed to load audit trail.');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadAudit();
  }, [loadAudit]);

  async function handleVerifyChain() {
    setVerifying(true);
    setVerifyError(null);
    try {
      const result = await verifyAuditChainApi();
      setVerifyResult(result);
    } catch (err) {
      setVerifyError(
        err instanceof ApiError ? err.message : 'Unable to verify audit hash chain.',
      );
    } finally {
      setVerifying(false);
    }
  }

  function formatMetadataSummary(metadata: Record<string, unknown> | null): string {
    if (!metadata) return '—';
    const parts: string[] = [];
    if (typeof metadata['targetEmail'] === 'string') {
      parts.push(`to: ${metadata['targetEmail']}`);
    }
    if (typeof metadata['permission'] === 'string') {
      parts.push(metadata['permission']);
    }
    if (typeof metadata['resource'] === 'string') {
      parts.push(metadata['resource']);
    }
    if (typeof metadata['authProvider'] === 'string') {
      parts.push(`provider: ${metadata['authProvider']}`);
    }
    if (parts.length > 0) return parts.join(' · ');
    if (typeof metadata['filename'] === 'string') {
      return metadata['filename'];
    }
    return '—';
  }

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div>
          <h2 className="text-xl font-semibold text-slate-900">Audit Trail</h2>
          <p className="mt-1 text-sm text-slate-500">
            {scope === 'ALL'
              ? 'Showing append-only cryptographic audit events across the entire vault.'
              : 'Showing append-only audit events for documents you own and your account activity.'}
          </p>
        </div>

        <div className="flex items-center gap-2.5 shrink-0">
          <button
            type="button"
            disabled={loading}
            onClick={() => void loadAudit()}
            className="inline-flex items-center gap-2 rounded-lg border border-slate-300 bg-white px-3.5 py-2 text-sm font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-50 transition-colors whitespace-nowrap"
          >
            <RefreshCw className="w-4 h-4" aria-hidden="true" />
            <span>Refresh</span>
          </button>

          <button
            type="button"
            disabled={verifying}
            onClick={handleVerifyChain}
            className="inline-flex items-center gap-2 rounded-lg bg-slate-900 px-4 py-2 text-sm font-medium text-white hover:bg-slate-800 disabled:opacity-50 transition-colors whitespace-nowrap"
          >
            <ShieldCheck className="w-4 h-4" aria-hidden="true" />
            <span>{verifying ? 'Verifying...' : 'Verify Chain'}</span>
          </button>
        </div>
      </div>

      {verifyError && (
        <div
          role="alert"
          className="px-4 py-3 text-sm text-red-700 bg-red-50 border border-red-200 rounded-lg"
        >
          {verifyError}
        </div>
      )}

      {verifyResult && (
        <div
          role="status"
          className={`px-4 py-3.5 rounded-lg border flex items-start gap-3 text-sm ${
            verifyResult.valid
              ? 'bg-emerald-50 border-emerald-200 text-emerald-900'
              : 'bg-red-50 border-red-200 text-red-900'
          }`}
        >
          {verifyResult.valid ? (
            <ShieldCheck className="w-5 h-5 text-emerald-700 shrink-0 mt-0.5" aria-hidden="true" />
          ) : (
            <ShieldAlert className="w-5 h-5 text-red-700 shrink-0 mt-0.5" aria-hidden="true" />
          )}
          <div>
            {verifyResult.valid ? (
              <>
                <p className="font-semibold">
                  Hash chain intact across {verifyResult.totalEntries}{' '}
                  {verifyResult.totalEntries === 1 ? 'entry' : 'entries'}.
                </p>
                {verifyResult.latestHash && (
                  <p className="mt-1 text-xs font-mono text-emerald-800 break-all">
                    Latest SHA-256: {verifyResult.latestHash}
                  </p>
                )}
              </>
            ) : (
              <>
                <p className="font-semibold">
                  Integrity violation detected at index {verifyResult.brokenAtIndex}.
                </p>
                <p className="mt-1 text-xs font-mono text-red-800">
                  Reason: {verifyResult.reason} · Total entries scanned: {verifyResult.totalEntries}
                </p>
              </>
            )}
          </div>
        </div>
      )}

      {error && (
        <div
          role="alert"
          className="px-4 py-3 text-sm text-red-700 bg-red-50 border border-red-200 rounded-lg"
        >
          {error}
        </div>
      )}

      <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
        {loading ? (
          <div className="divide-y divide-slate-100" aria-busy="true" aria-label="Loading audit log">
            {[0, 1, 2, 3].map((row) => (
              <div key={row} className="px-5 py-3.5 flex items-center justify-between gap-4">
                <div className="h-4 w-36 bg-slate-100 rounded animate-pulse" />
                <div className="h-4 w-48 bg-slate-100 rounded animate-pulse" />
                <div className="h-4 w-28 bg-slate-100 rounded animate-pulse" />
              </div>
            ))}
          </div>
        ) : entries.length === 0 ? (
          <div className="px-6 py-14 text-center text-sm text-slate-500">
            No audit events recorded yet. Upload, view, share, or revoke a document to populate the hash chain.
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full min-w-[820px] text-left border-collapse table-fixed">
              <thead>
                <tr className="border-b border-slate-200 bg-slate-50/70 text-xs font-medium text-slate-500">
                  <th scope="col" className="py-3 pl-5 pr-2 w-14">Seq</th>
                  <th scope="col" className="py-3 px-2 w-40">Timestamp</th>
                  <th scope="col" className="py-3 px-2 w-32">Action</th>
                  <th scope="col" className="py-3 px-2 w-48">Actor</th>
                  <th scope="col" className="py-3 px-2 w-40">Document</th>
                  <th scope="col" className="py-3 px-2">Details</th>
                  <th scope="col" className="py-3 pl-2 pr-5 w-28 text-right">SHA-256</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 text-xs">
                {entries.map((entry) => {
                  const summary = formatMetadataSummary(entry.metadata);
                  return (
                    <tr key={entry.id} className="hover:bg-slate-50/80 transition-colors">
                      <td className="py-3 pl-5 pr-2 font-mono text-slate-500 tabular-nums whitespace-nowrap">
                        #{entry.seq}
                      </td>
                      <td className="py-3 px-2 font-mono text-slate-600 tabular-nums truncate" title={entry.createdAt}>
                        {formatTimestamp(entry.createdAt)}
                      </td>
                      <td className="py-3 px-2 font-mono font-medium text-slate-900 truncate" title={entry.action}>
                        {entry.action}
                      </td>
                      <td className="py-3 px-2 text-slate-700 truncate" title={entry.actorEmail ?? 'System'}>
                        {entry.actorEmail ?? 'System'}
                      </td>
                      <td className="py-3 px-2 text-slate-700 truncate" title={entry.documentFilename ?? ''}>
                        {entry.documentFilename ?? '—'}
                      </td>
                      <td className="py-3 px-2 text-slate-500 truncate" title={summary}>
                        {summary}
                      </td>
                      <td
                        className="py-3 pl-2 pr-5 text-right font-mono text-slate-500 whitespace-nowrap"
                        title={entry.hash}
                      >
                        {entry.hash.slice(0, 10)}…
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </div>
  );
}
