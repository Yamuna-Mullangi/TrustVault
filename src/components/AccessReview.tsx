import { useCallback, useEffect, useRef, useState } from 'react';
import {
  ArrowDownToLine, ArrowUpRight, ChevronRight, Clock3, FileClock, FolderClosed, RefreshCw,
  Search, ShieldHalf, UserMinus, UsersRound,
} from 'lucide-react';
import {
  ApiError, formatTimestamp, listOwnedGrants, revokeDocumentShare,
  type AccessGrant, type DocumentItem,
} from '../lib/api.ts';
import { FileMark, PermissionLabel } from './WorkspaceOverview.tsx';
import { CircuitLoader } from './uiverse/CircuitLoader.tsx';
import { CornerButton } from './uiverse/CornerButton.tsx';

const REVIEW_AGE_DAYS = 30;
const DAY_IN_MS = 24 * 60 * 60 * 1000;
type Filter = 'all' | 'download' | 'older';

function isOlderGrant(grant: AccessGrant, timestamp: number) {
  return Date.parse(grant.updatedAt) <= timestamp - REVIEW_AGE_DAYS * DAY_IN_MS;
}

interface AccessReviewProps {
  shared: DocumentItem[];
  loadingDocuments: boolean;
  onOpenDocument: (id: string) => void;
  onOpenEvidence: (id: string, filename: string) => void;
}

export function AccessReview({ shared, loadingDocuments, onOpenDocument, onOpenEvidence }: AccessReviewProps) {
  const [tab, setTab] = useState<'outgoing' | 'incoming'>('outgoing');
  const [grants, setGrants] = useState<AccessGrant[]>([]);
  const [lastLoadedAt, setLastLoadedAt] = useState<number | null>(null);
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(true);
  const [filter, setFilter] = useState<Filter>('all');
  const [query, setQuery] = useState('');
  const [pending, setPending] = useState<AccessGrant | null>(null);
  const [revoking, setRevoking] = useState(false);
  const [revokeError, setRevokeError] = useState('');
  const [notice, setNotice] = useState('');
  const confirmDialog = useRef<HTMLDialogElement>(null);
  const requestRevision = useRef(0);

  const refreshGrants = useCallback(async () => {
    const revision = ++requestRevision.current;
    setLoading(true);
    setError('');
    try {
      const result = await listOwnedGrants();
      if (requestRevision.current !== revision) return;
      setGrants(result);
      setLastLoadedAt(Date.now());
    } catch (error) {
      if (requestRevision.current !== revision) return;
      setGrants([]);
      setLastLoadedAt(null);
      setError(error instanceof ApiError ? error.message : 'Unable to load active grants.');
    } finally {
      if (requestRevision.current === revision) setLoading(false);
    }
  }, []);

  useEffect(() => {
    void refreshGrants();
    return () => { requestRevision.current += 1; };
  }, [refreshGrants]);

  async function revokeGrant() {
    if (!pending || revoking) return;
    setRevoking(true);
    setRevokeError('');
    try {
      await revokeDocumentShare(pending.documentId, pending.userId);
      setGrants((current) => current.filter((grant) => grant.id !== pending.id));
      confirmDialog.current?.close();
      setNotice(`Access revoked for ${pending.email}.`);
      void refreshGrants();
    } catch (error) {
      setRevokeError(error instanceof ApiError ? error.message : 'Unable to revoke access.');
    } finally {
      setRevoking(false);
    }
  }

  const counts = {
    all: grants.length,
    download: grants.filter((grant) => grant.permission === 'DOWNLOAD').length,
    older: lastLoadedAt === null ? 0 : grants.filter((grant) => isOlderGrant(grant, lastLoadedAt)).length,
  };
  const search = query.trim().toLowerCase();
  const visible = grants.filter((grant) =>
    (filter === 'all' || (filter === 'download' && grant.permission === 'DOWNLOAD') ||
      (filter === 'older' && lastLoadedAt !== null && isOlderGrant(grant, lastLoadedAt))) &&
    [grant.filename, grant.email, grant.name].some((value) => value?.toLowerCase().includes(search)),
  );

  return (
    <div className="vault-section-stack">
      <section className="vault-review-heading">
        <div className="vault-page-heading">
          <span className="vault-file-mark moss"><ShieldHalf size={23} aria-hidden="true" /></span>
          <h1>Access Review</h1>
          <p>See who can access your documents, review permissions, and revoke a grant when it’s no longer needed.</p>
        </div>
        <CornerButton
          label="Refresh grants"
          tone="secondary"
          size="xs"
          disabled={loading}
          onClick={() => void refreshGrants()}
          icon={<RefreshCw size={15} aria-hidden="true" />}
        />
      </section>
      <div className="vault-review-metrics" role="group" aria-label="Filter active grants">
        {([
          ['all', 'Active grants', UsersRound, 'moss'],
          ['download', 'Can download', ArrowDownToLine, 'sage'],
          ['older', 'Unchanged 30+ days', Clock3, 'copper'],
        ] as const).map(([id, label, Icon, color]) => (
          <button className="vault-stat-card" key={id} type="button" aria-pressed={tab === 'outgoing' && filter === id}
            onClick={() => { setTab('outgoing'); setFilter(id); }}>
            <span className={`vault-file-mark ${color}`}><Icon size={20} aria-hidden="true" /></span>
            <span><span className="vault-review-metric-title">{label}</span><strong>{loading || error ? '—' : counts[id]}</strong></span>
          </button>
        ))}
      </div>
      {notice && <div className="vault-notice" role="status">{notice}</div>}
      <section className="vault-panel">
        <div className="vault-collection-tabs" role="group" aria-label="Access direction">
          <button type="button" aria-pressed={tab === 'outgoing'} onClick={() => setTab('outgoing')}>Grants you manage</button>
          <button type="button" aria-pressed={tab === 'incoming'} onClick={() => setTab('incoming')}>Shared with you <span>{shared.length}</span></button>
        </div>
        {tab === 'incoming' ? (
          loadingDocuments ? <CircuitLoader compact chipText="Shared" label="Loading shared documents…" /> :
          shared.length ? <div className="vault-recent-list">{shared.map((doc) => (
            <button key={doc.id} type="button" className="vault-recent-row" onClick={() => onOpenDocument(doc.id)}>
              <FileMark document={doc} /><span><strong>{doc.filename}</strong><small>{doc.ownerName ?? doc.ownerEmail ?? 'Shared document'}</small></span>
              <PermissionLabel permission={doc.permission} /><ChevronRight size={17} aria-hidden="true" />
            </button>
          ))}</div> : <div className="vault-empty"><h2>Nothing shared with you</h2></div>
        ) : (
          <>
            <div className="vault-table-tools">
              <label className="vault-search-field"><Search size={17} aria-hidden="true" /><input type="search" aria-label="Search grants" placeholder="Search documents or recipients" value={query} onChange={(event) => setQuery(event.target.value)} /></label>
              <span className="vault-review-summary">{loading ? 'Refreshing…' : error ? 'Unavailable' : `${visible.length} matching grant${visible.length === 1 ? '' : 's'}`}</span>
            </div>
            {filter === 'older' && <p className="vault-review-hint">Shows active grants unchanged for at least 30 days. These grants stay active until revoked.</p>}
            {error ? <p className="vault-access-error" role="alert">{error}</p> :
              loading ? <CircuitLoader compact chipText="Grants" label="Loading active grants…" /> :
              visible.length === 0 ? <div className="vault-empty"><span className="vault-file-mark moss"><UsersRound size={20} /></span>
                <h2>{grants.length ? 'No matching grants' : 'No active grants'}</h2>
                {grants.length > 0 && <CornerButton label="Clear filters" tone="secondary" size="xs" onClick={() => { setQuery(''); setFilter('all'); }} />}
              </div> : (
                <div className="vault-review-list">
                  {visible.map((grant) => (
                    <article className="vault-review-row" key={grant.id}>
                      <span className="vault-file-mark moss"><FolderClosed size={18} aria-hidden="true" /></span>
                      <div className="vault-review-file">
                        <button className="vault-text-button" type="button" onClick={() => onOpenDocument(grant.documentId)}>{grant.filename} <ArrowUpRight size={13} aria-hidden="true" /></button>
                        <span>{grant.name ? `${grant.name} · ${grant.email}` : grant.email}</span>
                      </div>
                      <div className="vault-review-permission"><PermissionLabel permission={grant.permission} /><small>Updated {formatTimestamp(grant.updatedAt)}</small></div>
                      <div className="vault-action-group vault-review-actions">
                        <CornerButton
                          label="History"
                          tone="secondary"
                          size="xs"
                          onClick={() => onOpenEvidence(grant.documentId, grant.filename)}
                          ariaLabel={`Audit history for ${grant.filename}`}
                          icon={<FileClock size={14} aria-hidden="true" />}
                        />
                        <CornerButton
                          label="Revoke"
                          tone="danger"
                          size="xs"
                          onClick={() => {
                            setPending(grant);
                            setRevokeError('');
                            confirmDialog.current?.showModal();
                          }}
                          ariaLabel={`Revoke access for ${grant.email} to ${grant.filename}`}
                          icon={<UserMinus size={14} aria-hidden="true" />}
                        />
                      </div>
                    </article>
                  ))}
                </div>
              )}
          </>
        )}
      </section>
      <dialog className="vault-search-dialog" ref={confirmDialog} aria-labelledby="grant-revoke-title"
        onClick={(event) => { if (event.target === event.currentTarget && !revoking) confirmDialog.current?.close(); }}
        onCancel={(event) => { if (revoking) event.preventDefault(); }}>
        <div className="vault-dialog-body">
          <div className="vault-panel-heading"><h2 id="grant-revoke-title">Revoke document access?</h2></div>
          <p className="vault-review-hint plain"><strong>{pending?.email}</strong> will lose access to <strong>{pending?.filename}</strong> immediately.</p>
          {revokeError && <p role="alert" className="vault-inline-error">{revokeError}</p>}
          <div className="vault-action-group">
            <CornerButton label="Cancel" tone="secondary" size="xs" disabled={revoking} onClick={() => confirmDialog.current?.close()} />
            <CornerButton label={revoking ? 'Revoking…' : 'Confirm revoke'} tone="danger-solid" size="xs" disabled={revoking} onClick={() => void revokeGrant()} />
          </div>
        </div>
      </dialog>
    </div>
  );
}
