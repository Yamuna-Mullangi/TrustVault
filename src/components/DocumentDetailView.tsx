import React, { useCallback, useEffect, useState } from 'react';
import { ArrowLeft, Eye, Download, Trash2, UserPlus, X } from 'lucide-react';
import {
  ApiError,
  deleteDocument,
  fetchDocumentContent,
  formatBytes,
  formatTimestamp,
  getDocumentDetail,
  listDocumentShares,
  revokeDocumentShare,
  shareDocument,
  type DocumentDetailResponse,
  type SessionUser,
  type ShareItem,
  type SharePermission,
} from '../lib/api.ts';

interface DocumentDetailViewProps {
  docId: string;
  currentUser: SessionUser;
  onBack: () => void;
  onOpenEvidence: (id: string, filename: string) => void;
  onDocumentDeleted: () => Promise<void>;
}

interface PreviewState {
  kind: 'text' | 'image' | 'pdf' | 'binary';
  contentType: string;
  textContent?: string;
  objectUrl?: string;
  message?: string;
}

export function DocumentDetailView({
  docId,
  currentUser,
  onBack,
  onOpenEvidence,
  onDocumentDeleted,
}: DocumentDetailViewProps) {
  const [detail, setDetail] = useState<DocumentDetailResponse | null>(null);
  const [shares, setShares] = useState<ShareItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const [shareEmail, setShareEmail] = useState('');
  const [sharePermission, setSharePermission] = useState<SharePermission>('VIEW');
  const [shareBusy, setShareBusy] = useState(false);
  const [shareFeedback, setShareFeedback] = useState<{
    type: 'success' | 'error';
    message: string;
  } | null>(null);
  const [revokingUserId, setRevokingUserId] = useState<string | null>(null);

  const [preview, setPreview] = useState<PreviewState | null>(null);
  const [viewerBusy, setViewerBusy] = useState<'view' | 'download' | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);

  const [confirmingDelete, setConfirmingDelete] = useState(false);
  const [deleting, setDeleting] = useState(false);

  const canManage = Boolean(
    detail && (detail.isOwner || currentUser.role === 'ADMIN'),
  );

  const loadData = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const docData = await getDocumentDetail(docId);
      setDetail(docData);

      if (docData.isOwner || currentUser.role === 'ADMIN') {
        const activeShares = await listDocumentShares(docId);
        setShares(activeShares);
      } else {
        setShares([]);
      }
    } catch (err) {
      setError(
        err instanceof ApiError
          ? err.message
          : 'Unable to load this document.',
      );
      setDetail(null);
    } finally {
      setLoading(false);
    }
  }, [docId, currentUser.role]);

  useEffect(() => {
    void loadData();
  }, [loadData]);

  useEffect(() => {
    return () => {
      if (preview?.objectUrl) {
        URL.revokeObjectURL(preview.objectUrl);
      }
    };
  }, [preview]);

  async function handleViewInline() {
    if (!detail) return;
    setActionError(null);
    setViewerBusy('view');
    try {
      const { blob, contentType } = await fetchDocumentContent(detail.document.id, {
        download: false,
      });

      if (preview?.objectUrl) {
        URL.revokeObjectURL(preview.objectUrl);
      }

      if (
        contentType.startsWith('text/') ||
        contentType === 'application/json' ||
        contentType === 'application/xml'
      ) {
        const textContent = await blob.text();
        setPreview({ kind: 'text', contentType, textContent });
      } else if (contentType.startsWith('image/')) {
        const objectUrl = URL.createObjectURL(blob);
        setPreview({ kind: 'image', contentType, objectUrl });
      } else if (contentType === 'application/pdf') {
        const objectUrl = URL.createObjectURL(blob);
        setPreview({ kind: 'pdf', contentType, objectUrl });
      } else {
        setPreview({ kind: 'binary', contentType });
      }
    } catch (err) {
      if (err instanceof ApiError && err.status === 415) {
        setPreview({
          kind: 'binary',
          contentType: detail.document.mimeType,
          message: err.message,
        });
      } else {
        setActionError(
          err instanceof ApiError ? err.message : 'Unable to view document.',
        );
      }
    } finally {
      setViewerBusy(null);
    }
  }

  async function handleDownload() {
    if (!detail) return;
    setActionError(null);
    setViewerBusy('download');
    try {
      const { blob } = await fetchDocumentContent(detail.document.id, {
        download: true,
      });
      const url = URL.createObjectURL(blob);
      const anchor = document.createElement('a');
      anchor.href = url;
      anchor.download = detail.document.filename;
      document.body.appendChild(anchor);
      anchor.click();
      anchor.remove();
      URL.revokeObjectURL(url);
    } catch (err) {
      setActionError(
        err instanceof ApiError ? err.message : 'Unable to download document.',
      );
    } finally {
      setViewerBusy(null);
    }
  }

  async function handleShareSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (!detail) return;
    setShareFeedback(null);

    if (!shareEmail.trim()) {
      setShareFeedback({
        type: 'error',
        message: 'Enter a recipient email address.',
      });
      return;
    }

    setShareBusy(true);
    try {
      const res = await shareDocument(
        detail.document.id,
        shareEmail.trim(),
        sharePermission,
      );
      setShareEmail('');
      setShareFeedback({
        type: 'success',
        message: res.reactivated
          ? `Restored ${res.share.permission} access for ${res.share.email}.`
          : `Granted ${res.share.permission} access to ${res.share.email}.`,
      });
      const updatedShares = await listDocumentShares(detail.document.id);
      setShares(updatedShares);
    } catch (err) {
      setShareFeedback({
        type: 'error',
        message: err instanceof ApiError ? err.message : 'Failed to share document.',
      });
    } finally {
      setShareBusy(false);
    }
  }

  async function handleRevoke(userId: string, email: string) {
    if (!detail) return;
    setShareFeedback(null);
    setRevokingUserId(userId);
    try {
      await revokeDocumentShare(detail.document.id, userId);
      setShares((prev) => prev.filter((s) => s.userId !== userId));
      setShareFeedback({
        type: 'success',
        message: `Revoked access for ${email}.`,
      });
    } catch (err) {
      setShareFeedback({
        type: 'error',
        message: err instanceof ApiError ? err.message : 'Failed to revoke access.',
      });
    } finally {
      setRevokingUserId(null);
    }
  }

  async function handleConfirmDelete() {
    if (!detail) return;
    setDeleting(true);
    setActionError(null);
    try {
      await deleteDocument(detail.document.id);
      await onDocumentDeleted();
    } catch (err) {
      setActionError(
        err instanceof ApiError ? err.message : 'Failed to delete document.',
      );
      setConfirmingDelete(false);
    } finally {
      setDeleting(false);
    }
  }

  if (loading) {
    return (
      <div className="bg-white border border-slate-200 rounded-xl p-8 space-y-4" aria-busy="true">
        <div className="h-6 w-64 bg-slate-100 rounded animate-pulse" />
        <div className="h-4 w-96 max-w-full bg-slate-100 rounded animate-pulse" />
      </div>
    );
  }

  if (error || !detail) {
    return (
      <div className="bg-white border border-slate-200 rounded-xl p-8">
        <button
          type="button"
          onClick={onBack}
          className="inline-flex items-center gap-1.5 text-sm font-medium text-slate-600 hover:text-slate-900"
        >
          <ArrowLeft className="w-4 h-4" aria-hidden="true" />
          <span>Back</span>
        </button>
        <div role="alert" className="mt-6 text-sm text-red-700 bg-red-50 border border-red-200 rounded-lg p-4">
          {error ?? 'Document not found.'}
        </div>
      </div>
    );
  }

  const { document: doc, permission, isOwner } = detail;

  // NOTE (UX ONLY): Hiding the Download button when permission === 'VIEW' is purely
  // a client-side UX convenience. The real security boundary is enforced on the server
  // in GET /api/documents/:id/content?download=1, which independently runs
  // getDocumentAccess() and returns HTTP 403 for VIEW-only recipients.
  const showDownloadButton = isOwner || permission === 'DOWNLOAD';

  return (
    <div className="vault-section-stack vault-document-detail">
      <div>
        <button
          type="button"
          onClick={onBack}
          className="inline-flex items-center gap-1.5 text-sm font-medium text-slate-600 hover:text-slate-900 transition-colors"
        >
          <ArrowLeft className="w-4 h-4" aria-hidden="true" />
          <span>Back</span>
        </button>
      </div>

      {/* Document Summary & Primary Actions */}
      <section className="bg-white border border-slate-200 rounded-xl p-6 lg:p-8">
        <div className="flex flex-col lg:flex-row lg:items-start justify-between gap-6">
          <div className="min-w-0">
            <h1 className="text-2xl font-semibold text-slate-900 tracking-tight break-words">
              {doc.filename}
            </h1>
            <div className="mt-2 flex flex-wrap items-center gap-x-2.5 gap-y-1 text-xs text-slate-500">
              <span>Owner: {isOwner ? 'You' : doc.ownerEmail ?? doc.ownerId}</span>
              <span aria-hidden="true">·</span>
              <span className="font-medium text-slate-800">
                {isOwner
                  ? 'Full access'
                  : permission === 'DOWNLOAD'
                    ? 'View & Download'
                    : 'View only'}
              </span>
              <span aria-hidden="true">·</span>
              <span className="font-mono tabular-nums">{formatBytes(doc.sizeBytes)}</span>
              <span aria-hidden="true">·</span>
              <span className="font-mono">{doc.mimeType}</span>
              <span aria-hidden="true">·</span>
              <span className="font-mono tabular-nums">
                Uploaded {formatTimestamp(doc.createdAt)}
              </span>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2.5 shrink-0">
            <button
              type="button"
              disabled={viewerBusy !== null}
              onClick={handleViewInline}
              className="vault-button primary"
            >
              <Eye className="w-4 h-4" aria-hidden="true" />
              <span>{viewerBusy === 'view' ? 'Loading...' : 'View'}</span>
            </button>

            {showDownloadButton && (
              <button
                type="button"
                disabled={viewerBusy !== null}
                onClick={handleDownload}
                className="inline-flex items-center gap-2 rounded-lg border border-slate-300 bg-white px-4 py-2 text-sm font-medium text-slate-800 hover:bg-slate-50 disabled:opacity-50 transition-colors whitespace-nowrap"
              >
                <Download className="w-4 h-4" aria-hidden="true" />
                <span>{viewerBusy === 'download' ? 'Downloading...' : 'Download'}</span>
              </button>
            )}

            {canManage && (
              <button type="button" className="vault-button secondary" onClick={() => onOpenEvidence(doc.id, doc.filename)}>
                Audit history
              </button>
            )}

            {canManage && !confirmingDelete && (
              <button
                type="button"
                onClick={() => setConfirmingDelete(true)}
                className="inline-flex items-center gap-2 rounded-lg border border-red-200 bg-white px-3.5 py-2 text-sm font-medium text-red-700 hover:bg-red-50 transition-colors whitespace-nowrap"
              >
                <Trash2 className="w-4 h-4" aria-hidden="true" />
                <span>Delete</span>
              </button>
            )}
          </div>
        </div>

        {confirmingDelete && (
          <div className="mt-5 p-4 rounded-lg bg-red-50 border border-red-200 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
            <p className="text-sm text-red-800">
              Delete <span className="font-medium">{doc.filename}</span>? All access will be blocked immediately and recorded in the audit trail.
            </p>
            <div className="flex items-center gap-2 shrink-0">
              <button
                type="button"
                disabled={deleting}
                onClick={() => setConfirmingDelete(false)}
                className="px-3 py-1.5 text-sm font-medium text-slate-700 bg-white border border-slate-300 rounded-md hover:bg-slate-50 whitespace-nowrap"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={deleting}
                onClick={handleConfirmDelete}
                className="px-3 py-1.5 text-sm font-medium text-white bg-red-700 rounded-md hover:bg-red-800 disabled:opacity-50 whitespace-nowrap"
              >
                {deleting ? 'Deleting...' : 'Confirm delete'}
              </button>
            </div>
          </div>
        )}

        {actionError && (
          <div
            role="alert"
            className="mt-5 px-4 py-3 text-sm text-red-700 bg-red-50 border border-red-200 rounded-lg"
          >
            {actionError}
          </div>
        )}

        {/* Inline Document Preview */}
        {preview && (
          <div className="mt-6 pt-6 border-t border-slate-200">
            <div className="flex items-center justify-between mb-3">
              <h3 className="text-sm font-semibold text-slate-900">Inline preview</h3>
              <button
                type="button"
                onClick={() => {
                  if (preview.objectUrl) URL.revokeObjectURL(preview.objectUrl);
                  setPreview(null);
                }}
                aria-label="Close inline preview"
                className="inline-flex items-center gap-1 text-xs font-medium text-slate-500 hover:text-slate-900"
              >
                <X className="w-3.5 h-3.5" aria-hidden="true" />
                <span>Close</span>
              </button>
            </div>

            {preview.kind === 'text' && (
              <pre className="p-4 rounded-lg bg-slate-50 border border-slate-200 text-xs font-mono text-slate-800 overflow-x-auto max-h-96 whitespace-pre-wrap break-words">
                {preview.textContent}
              </pre>
            )}

            {preview.kind === 'image' && preview.objectUrl && (
              <div className="p-4 rounded-lg bg-slate-50 border border-slate-200 flex justify-center">
                <img
                  src={preview.objectUrl}
                  alt={doc.filename}
                  referrerPolicy="no-referrer"
                  className="max-h-96 object-contain rounded"
                />
              </div>
            )}

            {preview.kind === 'pdf' && preview.objectUrl && (
              <iframe
                src={
                  showDownloadButton
                    ? preview.objectUrl
                    : `${preview.objectUrl}#toolbar=0&navpanes=0`
                }
                title={`Preview of ${doc.filename}`}
                className="w-full h-[540px] rounded-lg border border-slate-200 bg-slate-50"
              />
            )}

            {preview.kind === 'binary' && (
              <div className="p-5 rounded-lg bg-slate-50 border border-slate-200 text-sm text-slate-600">
                {preview.message ? (
                  <p>{preview.message}</p>
                ) : (
                  <>
                    Inline preview is unavailable for <span className="font-mono text-xs">{preview.contentType}</span> files.
                    {showDownloadButton
                      ? ' Use the Download button above to save a local copy.'
                      : ' Your current permission is View only.'}
                  </>
                )}
              </div>
            )}
          </div>
        )}
      </section>

      {/* Owner / Admin Sharing & Moderation Panel */}
      {canManage && (
        <section className="bg-white border border-slate-200 rounded-xl p-6 lg:p-8 space-y-6">
          <div>
            <h3 className="text-lg font-semibold text-slate-900">
              {isOwner ? 'Share access' : 'Manage active shares'}
            </h3>
            <p className="mt-1 text-sm text-slate-500">
              {isOwner
                ? 'Grant view or download access to a registered TrustVault user.'
                : 'As an admin, you can inspect and revoke active shares on this document.'}
            </p>
          </div>

          {isOwner && (
            <form
              onSubmit={handleShareSubmit}
              className="flex flex-col sm:flex-row items-stretch sm:items-end gap-3"
            >
            <div className="flex-1">
              <label htmlFor="share-email" className="block text-xs font-medium text-slate-700">
                Recipient email
              </label>
              <input
                id="share-email"
                type="email"
                required
                value={shareEmail}
                onChange={(e) => setShareEmail(e.target.value)}
                placeholder="colleague@company.com"
                className="mt-1.5 block w-full rounded-lg border border-slate-300 bg-white px-3.5 py-2 text-sm text-slate-900 placeholder:text-slate-400 focus:border-[#38705c] focus:outline-none focus:ring-2 focus:ring-[#38705c33]"
              />
            </div>

            <div className="sm:w-44">
              <label htmlFor="share-permission" className="block text-xs font-medium text-slate-700">
                Permission
              </label>
              <select
                id="share-permission"
                value={sharePermission}
                onChange={(e) => setSharePermission(e.target.value as SharePermission)}
                className="mt-1.5 block w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900 focus:border-[#38705c] focus:outline-none focus:ring-2 focus:ring-[#38705c33]"
              >
                <option value="VIEW">View only</option>
                <option value="DOWNLOAD">View &amp; Download</option>
              </select>
            </div>

            <button
              type="submit"
              disabled={shareBusy}
              className="inline-flex items-center justify-center gap-2 rounded-lg bg-slate-900 px-4 py-2 text-sm font-medium text-white hover:bg-slate-800 disabled:opacity-50 transition-colors whitespace-nowrap shrink-0"
            >
              <UserPlus className="w-4 h-4" aria-hidden="true" />
              <span>{shareBusy ? 'Sharing...' : 'Share'}</span>
            </button>
            </form>
          )}

          {shareFeedback && (
            <div
              role={shareFeedback.type === 'error' ? 'alert' : 'status'}
              className={`px-4 py-2.5 text-sm rounded-lg border ${
                shareFeedback.type === 'error'
                  ? 'text-red-700 bg-red-50 border-red-200'
                  : 'text-emerald-800 bg-emerald-50 border-emerald-200'
              }`}
            >
              {shareFeedback.message}
            </div>
          )}

          <div className="pt-4 border-t border-slate-100">
            <h4 className="text-sm font-semibold text-slate-900">
              Active shares ({shares.length})
            </h4>

            {shares.length === 0 ? (
              <p className="mt-2 text-sm text-slate-500">
                No active shares. Only the owner can open this document.
              </p>
            ) : (
              <ul className="mt-3 divide-y divide-slate-100">
                {shares.map((share) => (
                  <li
                    key={share.id}
                    className="py-3 flex flex-col sm:flex-row sm:items-center justify-between gap-2"
                  >
                    <div className="min-w-0">
                      <p className="text-sm font-medium text-slate-900 truncate">
                        {share.name ? `${share.name} (${share.email})` : share.email}
                      </p>
                      <p className="text-xs text-slate-500">
                        <span>
                          {share.permission === 'DOWNLOAD' ? 'View & Download' : 'View only'}
                        </span>
                        <span className="mx-1.5" aria-hidden="true">·</span>
                        <span className="font-mono tabular-nums">
                          Granted {formatTimestamp(share.updatedAt)}
                        </span>
                      </p>
                    </div>
                    <button
                      type="button"
                      disabled={revokingUserId === share.userId}
                      onClick={() => handleRevoke(share.userId, share.email)}
                      aria-label={`Revoke access for ${share.email}`}
                      className="self-start sm:self-center px-3 py-1.5 text-xs font-medium text-red-700 border border-red-200 rounded-md hover:bg-red-50 disabled:opacity-50 transition-colors whitespace-nowrap shrink-0"
                    >
                      {revokingUserId === share.userId ? 'Revoking...' : 'Revoke'}
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </div>
        </section>
      )}
    </div>
  );
}
