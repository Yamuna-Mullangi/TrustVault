import { useState } from 'react';
import { ChevronRight, FolderClosed, Search, Upload } from 'lucide-react';
import { formatBytes, formatTimestamp, type DocumentItem } from '../lib/api.ts';
import { FileMark, PermissionLabel } from './WorkspaceOverview.tsx';
import { CornerButton } from './uiverse/CornerButton.tsx';
import { CircuitLoader } from './uiverse/CircuitLoader.tsx';

type Collection = 'all' | 'owned' | 'shared';
type Order = 'recent' | 'name' | 'largest';

interface DashboardViewProps {
  owned: DocumentItem[];
  shared: DocumentItem[];
  loading: boolean;
  onSelectDocument: (docId: string) => void;
  onUpload: () => void;
}

export function DashboardView({ owned, shared, loading, onSelectDocument, onUpload }: DashboardViewProps) {
  const [collection, setCollection] = useState<Collection>('all');
  const [search, setSearch] = useState('');
  const [order, setOrder] = useState<Order>('recent');
  const query = search.trim().toLowerCase();
  const collections = [
    { id: 'all', label: 'All documents', count: owned.length + shared.length },
    { id: 'owned', label: 'My documents', count: owned.length },
    { id: 'shared', label: 'Shared with me', count: shared.length },
  ] as const;
  const source = collection === 'owned' ? owned : collection === 'shared' ? shared : [...owned, ...shared];
  const visible = source.filter((doc) =>
    [doc.filename, doc.ownerName, doc.ownerEmail].some((value) => value?.toLowerCase().includes(query)),
  ).sort((a, b) => {
    if (order === 'largest') return b.sizeBytes - a.sizeBytes;
    if (order === 'name') return a.filename.localeCompare(b.filename);
    return b.createdAt.localeCompare(a.createdAt);
  });

  return (
    <div className="vault-section-stack">
      <div className="vault-page-heading"><span className="vault-file-mark moss"><FolderClosed size={22} /></span><h1>Documents</h1><p>Find, open, and manage the files you can access.</p></div>
      <section className="vault-panel">
        <div className="vault-collection-tabs" role="group" aria-label="Document collections">
          {collections.map(({ id, label, count }) => (
            <button type="button" key={id} aria-pressed={collection === id} onClick={() => setCollection(id)}>
              {label} <span>{count}</span>
            </button>
          ))}
        </div>
        <div className="vault-table-tools">
          <label className="vault-search-field"><Search size={17} aria-hidden="true" /><input type="search" aria-label="Filter documents" placeholder="Filter by name or owner" value={search} onChange={(event) => setSearch(event.target.value)} /></label>
          <label className="vault-inline-label">Sort by <select aria-label="Sort documents" value={order} onChange={(event) => setOrder(event.target.value as Order)}><option value="recent">Newest first</option><option value="name">Name A–Z</option><option value="largest">Largest first</option></select></label>
        </div>
        {loading ? <CircuitLoader compact chipText="Files" label="Loading documents…" /> : visible.length ? (
          <div className="vault-table-scroll">
            <table className="vault-table">
              <thead><tr><th scope="col">Document</th><th scope="col">Owner</th><th scope="col">Permission</th><th scope="col">Uploaded</th><th scope="col"><span className="sr-only">Open</span></th></tr></thead>
              <tbody>{visible.map((doc) => (
                <tr key={doc.id}>
                  <td><button type="button" className="vault-table-file" onClick={() => onSelectDocument(doc.id)}><FileMark document={doc} /><span><strong>{doc.filename}</strong><small>{formatBytes(doc.sizeBytes)}</small></span></button></td>
                  <td>{doc.access === 'OWNER' ? 'You' : doc.ownerName ?? doc.ownerEmail ?? '—'}</td>
                  <td><PermissionLabel permission={doc.permission} owned={doc.access === 'OWNER'} /></td>
                  <td>{formatTimestamp(doc.createdAt)}</td>
                  <td><button type="button" className="vault-icon-button" aria-label={`Open ${doc.filename}`} onClick={() => onSelectDocument(doc.id)}><ChevronRight size={17} /></button></td>
                </tr>
              ))}</tbody>
            </table>
          </div>
        ) : (
          <div className="vault-empty">
            <span className="vault-file-mark moss"><FolderClosed size={20} /></span>
            <h2>{query ? 'No matching documents' : collection === 'shared' ? 'Nothing shared with you' : 'No documents yet'}</h2>
            {query ? <button className="vault-button secondary" type="button" onClick={() => setSearch('')}>Clear search</button> :
              collection !== 'shared' && (
                <CornerButton
                  label="Upload document"
                  tone="pine"
                  size="compact"
                  onClick={onUpload}
                  icon={<Upload size={16} aria-hidden="true" />}
                />
              )}
          </div>
        )}
      </section>
    </div>
  );
}
