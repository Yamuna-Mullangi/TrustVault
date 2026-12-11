import {
  ArrowDownToLine, ArrowRight, ChevronRight, Eye, File, FileImage, FileText,
  FolderClosed, HardDrive, LockKeyhole, ShieldHalf, Upload, UsersRound,
} from 'lucide-react';
import { formatBytes, type DocumentItem } from '../lib/api.ts';
import { vaultArtworkUrl } from '../lib/vaultArtwork.ts';
import { CornerButton } from './uiverse/CornerButton.tsx';
import { CircuitLoader } from './uiverse/CircuitLoader.tsx';

export function FileMark({ document }: { document: DocumentItem }) {
  const image = document.mimeType.startsWith('image/');
  const pdf = document.mimeType === 'application/pdf';
  const Icon = image ? FileImage : pdf || document.mimeType.startsWith('text/') ? FileText : File;
  return <span className={`vault-file-mark ${image ? 'sage' : pdf ? 'copper' : 'moss'}`}><Icon size={19} strokeWidth={1.7} aria-hidden="true" /></span>;
}

export function PermissionLabel({ permission, owned = false }: { permission: 'VIEW' | 'DOWNLOAD'; owned?: boolean }) {
  const Icon = owned ? LockKeyhole : permission === 'VIEW' ? Eye : ArrowDownToLine;
  return <span className={`vault-pill ${owned ? 'neutral' : permission === 'VIEW' ? 'moss' : 'sage'}`}>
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
          <div className="vault-action-group">
            <CornerButton
              label={uploading ? 'Uploading…' : 'Upload document'}
              tone="brass"
              onClick={onUpload}
              disabled={uploading}
              icon={<Upload size={16} aria-hidden="true" />}
            />
            <CornerButton
              label="Review access"
              tone="pine"
              onClick={onAccess}
              icon={<ShieldHalf size={16} aria-hidden="true" />}
            />
          </div>
        </div>
      </section>

      <div className="vault-stats">
        {[
          { label: 'Owned documents', value: owned.length, icon: FolderClosed, tone: 'moss' },
          { label: 'Shared with you', value: shared.length, icon: UsersRound, tone: 'sage' },
          { label: 'Storage used', value: formatBytes(storage), icon: HardDrive, tone: 'copper' },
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
          {loading ? <CircuitLoader compact chipText="Vault" label="Loading documents…" /> :
            newest.length === 0 ? (
              <div className="vault-empty compact">
                <span className="vault-file-mark moss"><FolderClosed size={20} /></span>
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
              style={{ background: shared.length ? `conic-gradient(#2c654e ${ratio}%, #adc590 0)` : undefined }}>
              <span><strong>{loading ? '—' : shared.length}</strong><small>Shared files</small></span>
            </div>
            <ul className="vault-chart-legend">
              <li><i className="moss-dot" /> View only <b>{loading ? '—' : viewCount}</b></li>
              <li><i className="sage-dot" /> Download <b>{loading ? '—' : downloadCount}</b></li>
            </ul>
          </div>
          <CornerButton
            label="Open Access Review"
            tone="secondary"
            size="compact"
            fullWidth
            className="mx-3 mb-3 mt-0"
            onClick={onAccess}
            icon={<ArrowRight size={15} aria-hidden="true" />}
          />
        </section>
      </div>
    </div>
  );
}
