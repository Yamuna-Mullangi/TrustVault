import { useEffect, useState } from 'react';
import {
  ArrowDownToLine, ArrowRight, ChevronRight, Eye, File, FileImage, FileText,
  FolderClosed, HardDrive, LockKeyhole, ShieldHalf, Upload, UsersRound,
} from 'lucide-react';
import { ApiError, formatBytes, formatTimestamp, listDocumentShares, type DocumentItem, type ShareItem } from '../lib/api.ts';
import { vaultArtworkUrl } from '../lib/vaultArtwork.ts';

export function FileMark({ document }: { document: DocumentItem }) {
  const image = document.mimeType.startsWith('image/');
  const pdf = document.mimeType === 'application/pdf';
  const Icon = image ? FileImage : pdf || document.mimeType.startsWith('text/') ? FileText : File;
  return <span className={`vault-file-mark ${image ? 'green' : pdf ? 'rose' : 'violet'}`}><Icon size={19} strokeWidth={1.7} aria-hidden="true" /></span>;
}

export function PermissionLabel({ permission, owned = false }: { permission: 'VIEW' | 'DOWNLOAD'; owned?: boolean }) {
  const Icon = owned ? LockKeyhole : permission === 'VIEW' ? Eye : ArrowDownToLine;
  return <span className={`vault-pill ${owned ? 'neutral' : permission === 'VIEW' ? 'violet' : 'green'}`}>
    <Icon size={13} aria-hidden="true" />{owned ? 'Owner' : permission === 'VIEW' ? 'View only' : 'Download'}
  </span>;
}

interface Collections {
  owned: DocumentItem[];
  shared: DocumentItem[];
  loading: boolean;
  onOpen: (id: string) => void;
}

export function WorkspaceOverview({
  owned, shared, loading, onOpen, onUpload, uploading, onDocuments, onAccess,
}: Collections & {
  onUpload: () => void; uploading: boolean; onDocuments: () => void; onAccess: () => void;
}) {
  const viewCount = shared.filter((doc) => doc.permission === 'VIEW').length;
  const downloadCount = shared.length - viewCount;
  const ratio = shared.length ? Math.round(viewCount / shared.length * 100) : 0;
  const newest = [...owned, ...shared].sort((a, b) => b.createdAt.localeCompare(a.createdAt)).slice(0, 5);
  const storage = owned.reduce((total, doc) => total + doc.sizeBytes, 0);

  return (
    <div className="vault-section-stack">
      <section className="vault-hero" aria-labelledby="overview-title">
        <img src={vaultArtworkUrl} alt="" fetchPriority="high" />
        <div className="vault-hero-content">
          <h1 id="overview-title">Vault overview</h1>
          <p>Keep sensitive documents in one place, share them with the right people, and review every access event.</p>
          <button type="button" className="vault-button hero" onClick={onUpload} disabled={uploading}><Upload size={17} /> {uploading ? 'Uploading…' : 'Upload document'}</button>
        </div>
      </section>

      <div className="vault-stats">
        {[
          { label: 'Owned documents', value: owned.length, icon: FolderClosed, tone: 'violet' },
          { label: 'Shared with you', value: shared.length, icon: UsersRound, tone: 'green' },
          { label: 'Storage used', value: formatBytes(storage), icon: HardDrive, tone: 'rose' },
        ].map(({ label, value, icon: Icon, tone }) => (
          <section className="vault-stat-card" key={label}>
            <span className={`vault-file-mark ${tone}`}><Icon size={20} strokeWidth={1.7} aria-hidden="true" /></span>
            <div><p>{label}</p><strong>{loading ? '—' : value}</strong></div>
          </section>
        ))}
      </div>

      <div className="vault-overview-grid">
        <section className="vault-panel" aria-labelledby="recent-documents">
          <div className="vault-panel-heading padded">
            <h2 id="recent-documents">Recent documents</h2>
            <button type="button" className="vault-text-button" onClick={onDocuments}>View all <ArrowRight size={15} /></button>
          </div>
          {loading ? <p className="vault-loading-inline" role="status">Loading documents…</p> :
            newest.length === 0 ? (
              <div className="vault-empty compact">
                <span className="vault-file-mark violet"><FolderClosed size={20} /></span>
                <h3>No documents yet</h3><p>Upload a file or open one shared with you.</p>
              </div>
            ) : (
              <div className="vault-recent-list">
                {newest.map((doc) => (
                  <button type="button" key={doc.id} className="vault-recent-row" onClick={() => onOpen(doc.id)}>
                    <FileMark document={doc} />
                    <span><strong>{doc.filename}</strong><small>{formatBytes(doc.sizeBytes)} · {doc.access === 'OWNER' ? 'Owned by you' : doc.ownerName ?? doc.ownerEmail ?? 'Shared with you'}</small></span>
                    <PermissionLabel permission={doc.permission} owned={doc.access === 'OWNER'} />
                    <ChevronRight size={17} aria-hidden="true" />
                  </button>
                ))}
              </div>
            )}
        </section>

        <section className="vault-panel vault-permission-panel" aria-labelledby="sharing-overview">
          <div className="vault-panel-heading padded"><h2 id="sharing-overview">Incoming access</h2></div>
          <div className="vault-ring-layout">
            <div className="vault-ring" aria-hidden="true"
              style={{ background: shared.length ? `conic-gradient(#6747d7 ${ratio}%, #a5dfd4 0)` : undefined }}>
              <span><strong>{loading ? '—' : shared.length}</strong><small>Shared files</small></span>
            </div>
            <ul className="vault-chart-legend">
              <li><i className="violet-dot" /> View only <b>{loading ? '—' : viewCount}</b></li>
              <li><i className="green-dot" /> Download <b>{loading ? '—' : downloadCount}</b></li>
            </ul>
          </div>
          <button type="button" className="vault-button secondary vault-access-link" onClick={onAccess}>Open Access Center <ArrowRight size={16} /></button>
        </section>
      </div>
    </div>
  );
}

export function AccessCenter({ owned, shared, loading, onOpen }: Collections) {
  const [selected, setSelected] = useState('');
  const [tab, setTab] = useState<'outgoing' | 'incoming'>('outgoing');
  const [results, setResults] = useState<{ id: string; shares: ShareItem[]; error?: string } | null>(null);
  const [reload, setReload] = useState(0);
  const doc = owned.find((item) => item.id === selected) ?? owned[0];
  const docId = doc?.id;
  const loaded = results?.id === docId ? results : null;

  useEffect(() => {
    if (!docId || tab !== 'outgoing') return;
    let active = true;
    listDocumentShares(docId).then(
      (shares) => { if (active) setResults({ id: docId, shares }); },
      (error) => {
        if (active) setResults({ id: docId, shares: [], error: error instanceof ApiError ? error.message : 'Unable to load active shares.' });
      },
    );
    return () => { active = false; };
  }, [docId, tab, reload]);

  return (
    <div className="vault-section-stack">
      <div className="vault-page-heading"><span className="vault-file-mark violet"><ShieldHalf size={22} /></span><h1>Access Center</h1><p>Review who has access to your files and what colleagues have shared with you.</p></div>
      <section className="vault-panel">
        <div className="vault-collection-tabs" role="group" aria-label="Access direction">
          <button type="button" aria-pressed={tab === 'outgoing'} onClick={() => setTab('outgoing')}>Manage access</button>
          <button type="button" aria-pressed={tab === 'incoming'} onClick={() => setTab('incoming')}>Shared with me <span>{shared.length}</span></button>
        </div>
        {loading ? <p className="vault-loading-inline" role="status">Loading documents…</p> : tab === 'incoming' ? (
          shared.length ? <div className="vault-recent-list">{shared.map((item) => (
            <button className="vault-recent-row" type="button" key={item.id} onClick={() => onOpen(item.id)}>
              <FileMark document={item} /><span><strong>{item.filename}</strong><small>{item.ownerName ?? item.ownerEmail ?? 'Shared document'}</small></span>
              <PermissionLabel permission={item.permission} /><ChevronRight size={17} />
            </button>
          ))}</div> : <div className="vault-empty"><h2>Nothing shared with you</h2><p>New shares will appear here.</p></div>
        ) : doc ? (
          <>
            <div className="vault-access-toolbar">
              <label>Choose an owned document<select value={doc.id} onChange={(event) => setSelected(event.target.value)}>
                {owned.map((item) => <option key={item.id} value={item.id}>{item.filename}</option>)}
              </select></label>
              <button type="button" className="vault-button primary" onClick={() => onOpen(doc.id)}>Manage document <ArrowRight size={16} /></button>
            </div>
            {!loaded ? <p className="vault-loading-inline" role="status">Loading active shares…</p> : loaded.error ? (
              <div className="vault-access-error" role="alert">{loaded.error} <button type="button" className="vault-text-button" onClick={() => { setResults(null); setReload((value) => value + 1); }}>Retry</button></div>
            ) : !loaded.shares.length ? <div className="vault-empty compact"><h2>No active shares</h2><p>Use Manage document to grant access.</p></div> : (
              <ul className="vault-active-shares">
                {loaded.shares.map((share) => (
                  <li key={share.id}>
                    <span className="vault-file-mark violet"><UsersRound size={19} /></span>
                    <div><strong>{share.name || share.email}</strong><small>{share.name ? share.email + ' · ' : ''}Granted {formatTimestamp(share.updatedAt)}</small></div>
                    <PermissionLabel permission={share.permission} />
                  </li>
                ))}
              </ul>
            )}
          </>
        ) : <div className="vault-empty"><h2>No owned documents</h2><p>Upload a document to manage its access here.</p></div>}
      </section>
    </div>
  );
}
