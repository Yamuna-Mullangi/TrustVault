import {
  auth,
  getFirebaseIdToken,
  logOut as firebaseSignOut,
} from './firebase.ts';

export type UserRole = 'USER' | 'ADMIN';
export type SharePermission = 'VIEW' | 'DOWNLOAD';

export interface SessionUser {
  id: string;
  email: string;
  name: string | null;
  role: UserRole;
}

export interface DocumentItem {
  id: string;
  ownerId: string;
  ownerEmail?: string;
  ownerName?: string | null;
  filename: string;
  mimeType: string;
  sizeBytes: number;
  createdAt: string;
  updatedAt: string;
  access: 'OWNER' | 'SHARED';
  permission: SharePermission;
}

export interface DocumentListResponse {
  owned: DocumentItem[];
  shared: DocumentItem[];
  documents: DocumentItem[];
}

export interface DocumentDetailResponse {
  document: {
    id: string;
    ownerId: string;
    ownerEmail?: string;
    ownerName?: string | null;
    filename: string;
    mimeType: string;
    sizeBytes: number;
    createdAt: string;
    updatedAt: string;
  };
  permission: SharePermission;
  isOwner: boolean;
}

export interface ShareItem {
  id: string;
  documentId: string;
  userId: string;
  email: string;
  name: string | null;
  permission: SharePermission;
  revokedAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface AccessGrant {
  id: string;
  documentId: string;
  filename: string;
  userId: string;
  email: string;
  name: string | null;
  permission: SharePermission;
  updatedAt: string;
}

export async function listOwnedGrants(): Promise<AccessGrant[]> {
  const res = await apiFetch('/api/access/review');
  const data = (await res.json()) as { grants: AccessGrant[] };
  return data.grants;
}

export interface AuditLogEntry {
  id: string;
  seq: number;
  actorId: string | null;
  actorEmail: string | null;
  actorName: string | null;
  action: string;
  documentId: string | null;
  documentFilename: string | null;
  metadata: Record<string, unknown> | null;
  createdAt: string;
  hash: string;
  prevHash: string | null;
}

export type AuditVerifyResponse =
  | {
      valid: true;
      totalEntries: number;
      latestHash: string | null;
    }
  | {
      valid: false;
      brokenAtIndex: number;
      entryId?: string;
      reason: string;
      totalEntries: number;
    };

export class ApiError extends Error {
  status: number;
  constructor(message: string, status: number) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
  }
}

/**
 * In-memory Bearer token for credentials authentication.
 * Deliberately never stored in localStorage or sessionStorage.
 */
let memoryAuthToken: string | null = null;

export function setMemoryAuthToken(token: string | null): void {
  memoryAuthToken = token;
}

export function getMemoryAuthToken(): string | null {
  return memoryAuthToken;
}

async function resolveBearerToken(): Promise<string | null> {
  if (memoryAuthToken) {
    return memoryAuthToken;
  }
  return getFirebaseIdToken();
}

async function parseErrorMessage(res: Response): Promise<string> {
  try {
    const data = (await res.json()) as { error?: string };
    if (data?.error) return data.error;
  } catch {
    // ignore non-JSON body
  }
  return `Request failed (${res.status})`;
}

async function apiFetch(
  input: string,
  init: RequestInit = {},
  attachBearer: boolean = true,
): Promise<Response> {
  const headers = new Headers(init.headers);
  headers.set('X-TrustVault-Client', '1');
  if (attachBearer) {
    const token = await resolveBearerToken();
    if (token) {
      headers.set('Authorization', `Bearer ${token}`);
    }
  }
  if (typeof init.body === 'string' && !headers.has('Content-Type')) {
    headers.set('Content-Type', 'application/json');
  }
  const res = await fetch(input, {
    ...init,
    headers,
    credentials: 'same-origin',
  });
  if (!res.ok) {
    throw new ApiError(await parseErrorMessage(res), res.status);
  }
  return res;
}

export async function registerWithCredentials(input: {
  name: string;
  email: string;
  password: string;
}): Promise<SessionUser> {
  const res = await apiFetch(
    '/api/auth/register',
    {
      method: 'POST',
      body: JSON.stringify(input),
    },
    false,
  );
  const data = (await res.json()) as {
    token: string;
    session: { user: SessionUser };
  };
  setMemoryAuthToken(data.token);
  return data.session.user;
}

export async function loginWithCredentials(input: {
  email: string;
  password: string;
}): Promise<SessionUser> {
  const res = await apiFetch(
    '/api/auth/login',
    {
      method: 'POST',
      body: JSON.stringify(input),
    },
    false,
  );
  const data = (await res.json()) as {
    token: string;
    session: { user: SessionUser };
  };
  setMemoryAuthToken(data.token);
  return data.session.user;
}

export async function fetchCurrentSession(
  options: { propagateErrors?: boolean } = {},
): Promise<SessionUser | null> {
  try {
    const res = await apiFetch('/api/auth/session');
    const data = (await res.json()) as { session: { user: SessionUser } };
    return data.session.user;
  } catch (error) {
    if (options.propagateErrors && error instanceof ApiError && error.status !== 401) {
      throw error;
    }
    return null;
  }
}

export async function signOutAll(): Promise<void> {
  setMemoryAuthToken(null);
  try {
    await fetch('/api/auth/logout', {
      method: 'POST',
      credentials: 'same-origin',
      headers: { 'X-TrustVault-Client': '1' },
    });
  } catch {
    // Best-effort server cookie clear
  }
  if (auth.currentUser) {
    await firebaseSignOut();
  }
}

export async function listDocuments(): Promise<DocumentListResponse> {
  const res = await apiFetch('/api/documents');
  return (await res.json()) as DocumentListResponse;
}

export async function uploadDocument(file: File): Promise<DocumentDetailResponse['document']> {
  // Buffer file bytes in memory first so mobile browsers (e.g. Android content:// URIs)
  // do not fail mid-request with ERR_UPLOAD_FILE_CHANGED during FormData streaming.
  const buffer = await file.arrayBuffer();
  const bufferedFile = new File([buffer], file.name, {
    type: file.type || 'application/octet-stream',
  });
  const formData = new FormData();
  formData.append('file', bufferedFile, file.name);
  const res = await apiFetch('/api/documents', {
    method: 'POST',
    body: formData,
  });
  const data = (await res.json()) as { document: DocumentDetailResponse['document'] };
  return data.document;
}

export async function getDocumentDetail(docId: string): Promise<DocumentDetailResponse> {
  const res = await apiFetch(`/api/documents/${encodeURIComponent(docId)}`);
  return (await res.json()) as DocumentDetailResponse;
}

export async function fetchDocumentContent(
  docId: string,
  options: { download?: boolean } = {},
): Promise<{ blob: Blob; contentType: string }> {
  const suffix = options.download ? '?download=1' : '';
  const res = await apiFetch(`/api/documents/${encodeURIComponent(docId)}/content${suffix}`);
  const contentType = res.headers.get('Content-Type') ?? 'application/octet-stream';
  const blob = await res.blob();
  return { blob, contentType };
}

export async function listDocumentShares(docId: string): Promise<ShareItem[]> {
  const res = await apiFetch(`/api/documents/${encodeURIComponent(docId)}/shares`);
  const data = (await res.json()) as { shares: ShareItem[] };
  return data.shares;
}

export async function shareDocument(
  docId: string,
  email: string,
  permission: SharePermission,
): Promise<{ share: ShareItem; reactivated: boolean }> {
  const res = await apiFetch(`/api/documents/${encodeURIComponent(docId)}/shares`, {
    method: 'POST',
    body: JSON.stringify({ email, permission }),
  });
  return (await res.json()) as { share: ShareItem; reactivated: boolean };
}

export async function revokeDocumentShare(docId: string, userId: string): Promise<void> {
  await apiFetch(
    `/api/documents/${encodeURIComponent(docId)}/shares/${encodeURIComponent(userId)}`,
    { method: 'DELETE' },
  );
}

export async function deleteDocument(docId: string): Promise<void> {
  await apiFetch(`/api/documents/${encodeURIComponent(docId)}`, {
    method: 'DELETE',
  });
}

export async function listAuditLogs(documentId?: string): Promise<{
  entries: AuditLogEntry[];
  scope: 'ALL' | 'OWNED';
}> {
  const suffix = documentId ? `?documentId=${encodeURIComponent(documentId)}` : '';
  const res = await apiFetch(`/api/audit${suffix}`);
  return (await res.json()) as { entries: AuditLogEntry[]; scope: 'ALL' | 'OWNED' };
}

export async function verifyAuditChainApi(): Promise<AuditVerifyResponse> {
  const res = await apiFetch('/api/audit/verify');
  return (await res.json()) as AuditVerifyResponse;
}

export function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

export function formatTimestamp(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  return date.toLocaleString(undefined, {
    year: 'numeric',
    month: 'short',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
  });
}
