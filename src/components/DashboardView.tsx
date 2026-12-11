import React, { useMemo, useRef, useState } from 'react';
import { Upload, Search, FileText, ChevronRight } from 'lucide-react';
import {
  ApiError,
  formatBytes,
  formatTimestamp,
  uploadDocument,
  type DocumentItem,
  type SessionUser,
} from '../lib/api.ts';

interface DashboardViewProps {
  currentUser: SessionUser;
  owned: DocumentItem[];
  shared: DocumentItem[];
  loading: boolean;
  error: string | null;
  onRefresh: () => Promise<void>;
  onSelectDocument: (docId: string) => void;
}

const MAX_UPLOAD_BYTES = 10 * 1024 * 1024;

export function DashboardView({
  currentUser,
  owned,
  shared,
  loading,
  error,
  onRefresh,
  onSelectDocument,
}: DashboardViewProps) {
  const [activeTab, setActiveTab] = useState<'owned' | 'shared'>('owned');
  const [searchQuery, setSearchQuery] = useState('');
  const [uploading, setUploading] = useState(false);
  const [uploadError, setUploadError] = useState<string | null>(null);
  const [uploadNotice, setUploadNotice] = useState<string | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const visibleDocuments = useMemo(() => {
    const source = activeTab === 'owned' ? owned : shared;
    const query = searchQuery.trim().toLowerCase();
    if (!query) return source;
    return source.filter((doc) => {
      const ownerText = `${doc.ownerName ?? ''} ${doc.ownerEmail ?? ''}`.toLowerCase();
      return (
        doc.filename.toLowerCase().includes(query) ||
        ownerText.includes(query) ||
        doc.permission.toLowerCase().includes(query)
      );
    });
  }, [activeTab, owned, shared, searchQuery]);

  async function handleFileChange(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;

    setUploadError(null);
    setUploadNotice(null);

    if (file.size === 0) {
      setUploadError('Cannot upload an empty file.');
      return;
    }
    if (file.size > MAX_UPLOAD_BYTES) {
      setUploadError('File exceeds the 10 MB upload limit.');
      return;
    }

    setUploading(true);
    try {
      const created = await uploadDocument(file);
      setActiveTab('owned');
      setUploadNotice(`Uploaded "${created.filename}" (${formatBytes(created.sizeBytes)}).`);
      await onRefresh();
    } catch (err) {
      setUploadError(
        err instanceof ApiError
          ? err.message
          : err instanceof Error && err.message
            ? `Upload failed: ${err.message}`
            : 'Failed to upload document.',
      );
    } finally {
      setUploading(false);
    }
  }

  function formatOwnerLabel(doc: DocumentItem): string {
    if (doc.ownerId === currentUser.id) {
      return 'You';
    }
    if (doc.ownerName && doc.ownerEmail) {
      return `${doc.ownerName} (${doc.ownerEmail})`;
    }
    return doc.ownerEmail ?? doc.ownerId;
  }

  function formatPermissionLabel(doc: DocumentItem): string {
    if (doc.access === 'OWNER') return 'Owner · Full access';
    return doc.permission === 'DOWNLOAD' ? 'View & Download' : 'View only';
  }

  return (
    <div className="space-y-6">
      {/* Toolbar: Tabs, Search, and Upload CTA */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div
          className="inline-flex items-center gap-1 p-1 bg-slate-100 rounded-lg self-start"
          role="tablist"
          aria-label="Document collections"
        >
          <button
            type="button"
            role="tab"
            aria-selected={activeTab === 'owned'}
            onClick={() => setActiveTab('owned')}
            className={`px-3.5 py-2 text-sm font-medium rounded-md transition-colors whitespace-nowrap shrink-0 ${
              activeTab === 'owned'
                ? 'bg-white text-slate-900 shadow-xs'
                : 'text-slate-600 hover:text-slate-900'
            }`}
          >
            My Documents ({owned.length})
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={activeTab === 'shared'}
            onClick={() => setActiveTab('shared')}
            className={`px-3.5 py-2 text-sm font-medium rounded-md transition-colors whitespace-nowrap shrink-0 ${
              activeTab === 'shared'
                ? 'bg-white text-slate-900 shadow-xs'
                : 'text-slate-600 hover:text-slate-900'
            }`}
          >
            Shared with Me ({shared.length})
          </button>
        </div>

        <div className="flex items-center gap-3">
          <div className="relative flex-1 sm:w-64">
            <Search
              className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none"
              aria-hidden="true"
            />
            <label htmlFor="vault-search" className="sr-only">
              Filter documents
            </label>
            <input
              id="vault-search"
              type="search"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="Filter by name or owner"
              className="w-full rounded-lg border border-slate-200 bg-white pl-9 pr-3 py-2 text-sm text-slate-900 placeholder:text-slate-400 focus:border-blue-600 focus:outline-none focus:ring-2 focus:ring-blue-600/20"
            />
          </div>

          <input
            ref={fileInputRef}
            type="file"
            aria-label="Choose document file to upload"
            onChange={handleFileChange}
            className="hidden"
          />
          <button
            type="button"
            disabled={uploading}
            onClick={() => fileInputRef.current?.click()}
            className="inline-flex items-center gap-2 rounded-lg bg-slate-900 px-4 py-2 text-sm font-medium text-white hover:bg-slate-800 disabled:opacity-50 transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-600 whitespace-nowrap shrink-0"
          >
            <Upload className="w-4 h-4" aria-hidden="true" />
            <span>{uploading ? 'Uploading...' : 'Upload'}</span>
          </button>
        </div>
      </div>

      {uploadError && (
        <div
          role="alert"
          className="px-4 py-3 text-sm text-red-700 bg-red-50 border border-red-200 rounded-lg"
        >
          {uploadError}
        </div>
      )}

      {uploadNotice && (
        <div
          role="status"
          className="px-4 py-3 text-sm text-emerald-800 bg-emerald-50 border border-emerald-200 rounded-lg"
        >
          {uploadNotice}
        </div>
      )}

      {error && (
        <div
          role="alert"
          className="px-4 py-3 text-sm text-red-700 bg-red-50 border border-red-200 rounded-lg flex items-center justify-between gap-4"
        >
          <span>{error}</span>
          <button
            type="button"
            onClick={() => void onRefresh()}
            className="text-sm font-medium text-red-800 underline hover:no-underline whitespace-nowrap shrink-0"
          >
            Retry
          </button>
        </div>
      )}

      {/* Document Data Table */}
      <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
        {loading ? (
          <div className="divide-y divide-slate-100" aria-busy="true" aria-label="Loading documents">
            {[0, 1, 2, 3].map((row) => (
              <div key={row} className="px-5 py-3.5 flex items-center justify-between gap-4">
                <div className="h-4 w-56 bg-slate-100 rounded animate-pulse" />
                <div className="h-4 w-32 bg-slate-100 rounded animate-pulse" />
                <div className="h-4 w-24 bg-slate-100 rounded animate-pulse" />
              </div>
            ))}
          </div>
        ) : visibleDocuments.length === 0 ? (
          <div className="px-6 py-16 text-center">
            <FileText className="w-8 h-8 text-slate-300 mx-auto" aria-hidden="true" />
            <h3 className="mt-4 text-base font-semibold text-slate-900">
              {searchQuery.trim()
                ? 'No matching documents'
                : activeTab === 'owned'
                  ? 'Your vault is empty'
                  : 'No documents shared with you'}
            </h3>
            <p className="mt-1.5 text-sm text-slate-500 max-w-sm mx-auto">
              {searchQuery.trim()
                ? 'Try clearing your filter or switching tabs.'
                : activeTab === 'owned'
                  ? 'Upload a document (up to 10 MB) to store it securely and manage recipient access.'
                  : 'Documents shared with your account appear here automatically until access is revoked.'}
            </p>
            {activeTab === 'owned' && !searchQuery.trim() && (
              <button
                type="button"
                onClick={() => fileInputRef.current?.click()}
                className="mt-5 inline-flex items-center gap-2 rounded-lg bg-slate-900 px-4 py-2 text-sm font-medium text-white hover:bg-slate-800 transition-colors whitespace-nowrap"
              >
                <Upload className="w-4 h-4" aria-hidden="true" />
                <span>Upload first document</span>
              </button>
            )}
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse">
              <thead>
                <tr className="border-b border-slate-200 bg-slate-50/70 text-xs font-medium text-slate-500">
                  <th scope="col" className="py-3 pl-5 pr-4">Document</th>
                  <th scope="col" className="py-3 px-4">Owner</th>
                  <th scope="col" className="py-3 px-4">Permission</th>
                  <th scope="col" className="py-3 px-4 text-right">Size</th>
                  <th scope="col" className="py-3 px-4 text-right">Uploaded</th>
                  <th scope="col" className="py-3 pl-4 pr-5 text-right">
                    <span className="sr-only">Open</span>
                  </th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 text-sm">
                {visibleDocuments.map((doc) => (
                  <tr
                    key={doc.id}
                    className="hover:bg-slate-50/80 transition-colors"
                  >
                    <td className="py-3.5 pl-5 pr-4 font-medium text-slate-900 max-w-xs">
                      <button
                        type="button"
                        onClick={() => onSelectDocument(doc.id)}
                        className="text-left hover:text-blue-700 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-600 truncate block w-full"
                      >
                        {doc.filename}
                      </button>
                    </td>
                    <td className="py-3.5 px-4 text-slate-600 whitespace-nowrap">
                      {formatOwnerLabel(doc)}
                    </td>
                    <td className="py-3.5 px-4 whitespace-nowrap">
                      <span
                        className={
                          doc.permission === 'DOWNLOAD'
                            ? 'text-slate-900 font-medium'
                            : 'text-amber-700 font-medium'
                        }
                      >
                        {formatPermissionLabel(doc)}
                      </span>
                    </td>
                    <td className="py-3.5 px-4 text-right font-mono text-xs text-slate-600 tabular-nums whitespace-nowrap">
                      {formatBytes(doc.sizeBytes)}
                    </td>
                    <td className="py-3.5 px-4 text-right font-mono text-xs text-slate-500 tabular-nums whitespace-nowrap">
                      {formatTimestamp(doc.createdAt)}
                    </td>
                    <td className="py-3.5 pl-4 pr-5 text-right whitespace-nowrap">
                      <button
                        type="button"
                        onClick={() => onSelectDocument(doc.id)}
                        aria-label={`Open ${doc.filename}`}
                        className="inline-flex items-center gap-1 text-xs font-medium text-slate-600 hover:text-slate-900 px-2.5 py-1.5 rounded-md hover:bg-slate-100 transition-colors"
                      >
                        <span>Details</span>
                        <ChevronRight className="w-3.5 h-3.5" aria-hidden="true" />
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </div>
  );
}
