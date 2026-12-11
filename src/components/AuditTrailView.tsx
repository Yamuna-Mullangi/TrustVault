import { useCallback, useEffect, useRef, useState } from 'react';
import { ArrowDownToLine, ArrowLeft, ChevronRight, ListChecks, RefreshCw, Search, ShieldAlert, ShieldCheck, X } from 'lucide-react';
import { ApiError, formatTimestamp, listAuditLogs, verifyAuditChainApi, type AuditLogEntry, type AuditVerifyResponse } from '../lib/api.ts';
import { buildAuditCsv } from '../lib/csv.ts';
import { CircuitLoader } from './uiverse/CircuitLoader.tsx';
import { CornerButton } from './uiverse/CornerButton.tsx';

const actionLabels: Record<string, string> = {
  UPLOAD: 'Uploaded', SHARE: 'Shared', REVOKE: 'Access revoked', VIEW: 'Viewed',
  VIEW_METADATA: 'Metadata viewed', DOWNLOAD: 'Downloaded', DELETE: 'Deleted',
  USER_REGISTERED: 'Registered', USER_LOGIN: 'Signed in', USER_LOGIN_FAILED: 'Sign-in failed',
};

function actionLabel(action: string) { return actionLabels[action] ?? action.replaceAll('_', ' '); }

interface AuditTrailProps {
  evidence?: { id: string; filename?: string };
  onBack?: () => void;
}

export function AuditTrailView({ evidence, onBack }: AuditTrailProps) {
  const evidenceId = evidence?.id;
  const [entries, setEntries] = useState<AuditLogEntry[]>([]);
  const [scope, setScope] = useState<'ALL' | 'OWNED' | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [verifying, setVerifying] = useState(false);
  const [verifyResult, setVerifyResult] = useState<AuditVerifyResponse | null>(null);
  const [verifyError, setVerifyError] = useState<string | null>(null);
  const [filter, setFilter] = useState('');
  const [search, setSearch] = useState('');
  const [dayFilter, setDayFilter] = useState('');
  const [selected, setSelected] = useState<AuditLogEntry | null>(null);
  const detailDialog = useRef<HTMLDialogElement>(null);

  const loadAudit = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const data = await listAuditLogs(evidenceId);
      setEntries(evidenceId ? data.entries.filter((entry) => entry.documentId === evidenceId) : data.entries);
      setScope(data.scope);
    } catch (error) {
      setEntries([]);
      setScope(null);
      setError(error instanceof ApiError ? error.message : 'Failed to load audit trail.');
    } finally {
      setLoading(false);
    }
  }, [evidenceId]);

  useEffect(() => { void loadAudit(); }, [loadAudit]);

  async function handleVerify() {
    setVerifying(true);
    setVerifyError(null);
    setVerifyResult(null);
    try {
      setVerifyResult(await verifyAuditChainApi());
    } catch (error) {
      setVerifyError(error instanceof ApiError ? error.message : 'Unable to verify the audit chain.');
    } finally {
      setVerifying(false);
    }
  }

  const actions = [...new Set(entries.map((entry) => entry.action))].sort();
  const today = new Date();
  const days = Array.from({ length: 7 }, (_, index) => {
    const day = new Date(Date.UTC(today.getUTCFullYear(), today.getUTCMonth(), today.getUTCDate() - 6 + index));
    const key = day.toISOString().slice(0, 10);
    return {
      key,
      label: day.toLocaleDateString(undefined, { weekday: 'short', timeZone: 'UTC' }),
      total: entries.filter((entry) => entry.createdAt.slice(0, 10) === key).length,
    };
  });
  const peak = Math.max(1, ...days.map((day) => day.total));
  const query = search.trim().toLowerCase();
  const visible = entries.filter((entry) =>
    (!dayFilter || entry.createdAt.slice(0, 10) === dayFilter) &&
    (!filter || entry.action === filter) &&
    [
      actionLabel(entry.action),
      entry.action,
      entry.actorEmail,
      entry.actorName,
      entry.actorId,
      entry.documentFilename,
      entry.documentId,
      entry.hash,
      entry.prevHash,
      String(entry.seq),
    ].some((value) => value?.toLowerCase().includes(query)),
  );

  const evidenceSubtitle =
    evidence?.filename ??
    entries.find((entry) => entry.documentFilename)?.documentFilename ??
    (evidenceId ? `Document ${evidenceId.slice(0, 8)}…` : undefined);

  function exportVisible() {
    const csv = buildAuditCsv(visible);
    const url = URL.createObjectURL(new Blob([csv], { type: 'text/csv;charset=utf-8' }));
    const link = document.createElement('a');
    link.href = url;
    link.download = 'trustvault-audit.csv';
    link.click();
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  return (
    <div className="vault-section-stack">
      <div className="vault-page-heading">
        {onBack && <button type="button" className="vault-text-button" onClick={onBack}><ArrowLeft size={15} /> Back</button>}
        <span className="vault-file-mark moss"><ListChecks size={22} /></span>
        <h1>{evidence ? 'Document evidence' : 'Audit Trail'}</h1>
        <p>{evidenceSubtitle ?? (scope === 'ALL' ? 'Review recent audit events across the vault.' : 'Review recent events for documents you own and your account activity.')}</p>
      </div>
      <section className="vault-integrity" aria-labelledby="chain-heading">
        <span className={`vault-file-mark ${verifyResult?.valid === false ? 'copper' : 'sage'}`}><ShieldCheck size={22} /></span>
        <div><h2 id="chain-heading">Chain integrity</h2>
          <p aria-live="polite">{verifyResult?.valid ? `Hash chain intact across ${verifyResult.totalEntries} entries.` :
            'Verify that the stored audit entries are linked in sequence.'}</p>
          {verifyResult?.valid === false && <p role="alert" className="vault-inline-error"><ShieldAlert size={16} /> Chain verification failed at position {verifyResult.brokenAtIndex + 1}.</p>}
          {verifyError && <p role="alert" className="vault-inline-error">{verifyError}</p>}
        </div>
        <CornerButton
          label={verifying ? 'Verifying…' : 'Verify chain'}
          tone="pine"
          size="compact"
          disabled={verifying}
          onClick={() => void handleVerify()}
          icon={<ShieldCheck size={16} aria-hidden="true" />}
        />
      </section>
      <section className="vault-panel vault-activity-panel" aria-labelledby="activity-chart-heading">
        <div>
          <h2 id="activity-chart-heading">Activity over 7 days</h2>
          <p>Based on loaded events. Select a day to filter the log below. Dates are in UTC.</p>
          {dayFilter && <button type="button" className="vault-text-button" onClick={() => setDayFilter('')}>Clear day filter</button>}
        </div>
        <div className="vault-day-chart" role="group" aria-label="Filter events by day">
          {days.map((day) => (
            <button key={day.key} type="button" disabled={loading || Boolean(error)}
              aria-label={`${day.key}, ${day.total} event${day.total === 1 ? '' : 's'}`} aria-pressed={dayFilter === day.key}
              onClick={() => setDayFilter((current) => current === day.key ? '' : day.key)}>
              <span className="vault-day-bar"><span style={{ height: `${Math.max(3, day.total / peak * 100)}%` }} /></span>
              <span>{day.label}</span>
            </button>
          ))}
        </div>
      </section>
      <section className="vault-panel" aria-labelledby="activity-heading">
        <div className="vault-panel-heading padded">
          <div><h2 id="activity-heading">Activity log</h2><p>{loading ? 'Loading events…' : `${visible.length} of ${entries.length} loaded events`}</p></div>
          <div className="vault-action-group">
            <CornerButton
              label="Refresh"
              tone="secondary"
              size="xs"
              disabled={loading}
              onClick={() => void loadAudit()}
              icon={<RefreshCw size={14} aria-hidden="true" />}
            />
            <CornerButton
              label="Export CSV"
              tone="secondary"
              size="xs"
              disabled={loading || !visible.length}
              onClick={exportVisible}
              icon={<ArrowDownToLine size={14} aria-hidden="true" />}
            />
          </div>
        </div>
        <div className="vault-table-tools">
          <label className="vault-search-field"><Search size={17} aria-hidden="true" /><input type="search" aria-label="Search audit events" placeholder="Search actors, documents, or hashes" value={search} onChange={(event) => setSearch(event.target.value)} /></label>
          <label className="vault-inline-label">Action <select aria-label="Filter audit actions" value={filter} onChange={(event) => setFilter(event.target.value)}><option value="">All actions</option>{actions.map((action) => <option key={action} value={action}>{actionLabel(action)}</option>)}</select></label>
        </div>
        {error ? <div className="vault-access-error" role="alert">{error}</div> : loading ? <CircuitLoader compact chipText="Audit" label="Loading audit events…" /> :
          visible.length === 0 ? <div className="vault-empty"><h2>{entries.length ? 'No matching events' : 'No events to show'}</h2>{entries.length > 0 && <CornerButton label="Clear filters" tone="secondary" size="xs" onClick={() => { setFilter(''); setSearch(''); setDayFilter(''); }} />}</div> : (
            <div className="vault-table-scroll">
              <table className="vault-table vault-audit-table">
                <thead><tr><th scope="col">Event</th><th scope="col">Actor</th><th scope="col">Document</th><th scope="col">Timestamp</th><th scope="col"><span className="sr-only">Inspect</span></th></tr></thead>
                <tbody>{visible.map((entry) => (
                  <tr key={entry.id}>
                    <td><span className={`vault-pill ${entry.action === 'REVOKE' || entry.action === 'DELETE' ? 'copper' : 'moss'}`}>{actionLabel(entry.action)}</span></td>
                    <td>{entry.actorName ?? entry.actorEmail ?? 'System'}</td><td>{entry.documentFilename ?? '—'}</td><td>{formatTimestamp(entry.createdAt)}</td>
                    <td><button className="vault-icon-button" type="button" aria-label={`Inspect event ${entry.seq}`} onClick={() => { setSelected(entry); detailDialog.current?.showModal(); }}><ChevronRight size={17} /></button></td>
                  </tr>
                ))}</tbody>
              </table>
            </div>
          )}
      </section>
      <dialog className="vault-search-dialog" ref={detailDialog} aria-labelledby="audit-detail-title"
        onClick={(event) => { if (event.target === event.currentTarget) detailDialog.current?.close(); }}>
        <div className="vault-dialog-body">
          <div className="vault-panel-heading"><h2 id="audit-detail-title">Event #{selected?.seq}</h2>
            <button type="button" className="vault-icon-button" aria-label="Close event" onClick={() => detailDialog.current?.close()}><X size={18} /></button>
          </div>
          {selected && <dl className="vault-event-detail">
            <dt>Action</dt><dd>{actionLabel(selected.action)}</dd>
            <dt>Actor</dt><dd>{selected.actorEmail ?? selected.actorId ?? 'System'}</dd>
            <dt>Document</dt><dd>{selected.documentFilename ?? selected.documentId ?? '—'}</dd>
            <dt>Timestamp</dt><dd>{formatTimestamp(selected.createdAt)}</dd>
            <dt>SHA-256</dt><dd><code>{selected.hash}</code></dd>
            <dt>Previous hash</dt><dd><code>{selected.prevHash ?? '—'}</code></dd>
            {selected.metadata && <><dt>Details</dt><dd><pre>{JSON.stringify(selected.metadata, null, 2)}</pre></dd></>}
          </dl>}
        </div>
      </dialog>
    </div>
  );
}
