import express, { type RequestHandler, type Router } from 'express';
import multer from 'multer';
import { normalizeEmail } from '../../lib/auth.ts';
import {
  drizzleAuthzRepository,
  getDocumentAccess,
  requireOwnerOrAdmin,
  type AuthzRepository,
} from '../../lib/authz.ts';
import {
  buildContentDisposition,
  drizzleDocumentsRepository,
  generateViewOnlyPreview,
  MAX_DOCUMENT_BYTES,
  normalizeMimeType,
  resolveSafeInlineMimeType,
  sanitizeFilename,
  type DocumentsRepository,
} from '../../lib/documents.ts';
import type { SharePermission } from '../db/schema.ts';
import { requireAuth as defaultRequireAuth, type AuthRequest } from '../middleware/auth.ts';

export interface DocumentsRouterDeps {
  requireAuth?: RequestHandler;
  authzRepo?: AuthzRepository;
  documentsRepo?: DocumentsRepository;
}

const UUID_REGEX =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const uploadMiddleware = multer({
  storage: multer.memoryStorage(),
  limits: {
    fileSize: MAX_DOCUMENT_BYTES,
    files: 1,
  },
}).single('file');

function handleFileUpload(
  req: express.Request,
  res: express.Response,
  next: express.NextFunction,
): void {
  uploadMiddleware(req, res, (err: unknown) => {
    if (!err) {
      next();
      return;
    }
    if (err instanceof multer.MulterError) {
      if (err.code === 'LIMIT_FILE_SIZE') {
        res.status(413).json({
          error: 'File exceeds the maximum allowed size of 10MB.',
        });
        return;
      }
      res.status(400).json({ error: 'Invalid file upload request.' });
      return;
    }
    res.status(400).json({ error: 'Failed to process uploaded file.' });
  });
}

function isDownloadRequested(query: express.Request['query']): boolean {
  const download = query['download'];
  const mode = query['mode'];
  return download === '1' || download === 'true' || mode === 'download';
}

function parseSharePermission(value: unknown): SharePermission | null {
  if (value === 'VIEW' || value === 'DOWNLOAD') {
    return value;
  }
  return null;
}

function formatMutationAuthError(reason: string): string {
  switch (reason) {
    case 'OWNER_OR_ADMIN_REQUIRED':
      return 'Forbidden: Only the document owner or an admin can perform this action.';
    case 'DOCUMENT_DELETED':
      return 'Document has been deleted.';
    case 'DOCUMENT_NOT_FOUND':
      return 'Document not found.';
    default:
      return 'Invalid document request.';
  }
}

export function createDocumentsRouter(deps: DocumentsRouterDeps = {}): Router {
  const router = express.Router();
  const requireAuth = deps.requireAuth ?? defaultRequireAuth;
  const authzRepo = deps.authzRepo ?? drizzleAuthzRepository;
  const documentsRepo = deps.documentsRepo ?? drizzleDocumentsRepository;

  /**
   * POST /api/documents
   * Accepts multipart/form-data (`file` field), limits size to 10MB, stores
   * bytes in PostgreSQL `bytea`, and writes Document + UPLOAD AuditLog inside a transaction.
   */
  router.post('/', requireAuth, handleFileUpload, async (req: AuthRequest, res) => {
    const user = req.session?.user;
    if (!user) {
      res.status(401).json({ error: 'Unauthorized' });
      return;
    }

    const file = req.file;
    if (!file) {
      res.status(400).json({ error: 'A file upload in field "file" is required.' });
      return;
    }

    if (file.buffer.length === 0) {
      res.status(400).json({ error: 'Uploaded file cannot be empty.' });
      return;
    }

    if (file.buffer.length > MAX_DOCUMENT_BYTES) {
      res.status(413).json({
        error: 'File exceeds the maximum allowed size of 10MB.',
      });
      return;
    }

    const filename = sanitizeFilename(file.originalname);
    const mimeType = normalizeMimeType(file.mimetype);

    try {
      const created = await documentsRepo.createDocumentWithAudit({
        ownerId: user.id,
        filename,
        mimeType,
        fileBytes: file.buffer,
      });

      res.status(201).json({ document: created });
    } catch (error) {
      console.error('POST /api/documents failed:', error);
      res.status(500).json({ error: 'Failed to upload document.' });
    }
  });

  /**
   * GET /api/documents
   * Returns documents owned by the user and documents actively shared with them
   * (`revokedAt IS NULL`, excluding soft-deleted documents).
   */
  router.get('/', requireAuth, async (req: AuthRequest, res) => {
    const user = req.session?.user;
    if (!user) {
      res.status(401).json({ error: 'Unauthorized' });
      return;
    }

    try {
      const result = await documentsRepo.listAccessibleDocuments(user.id);
      res.status(200).json(result);
    } catch (error) {
      console.error('GET /api/documents failed:', error);
      res.status(500).json({ error: 'Failed to load documents.' });
    }
  });

  /**
   * GET /api/documents/:id
   * Runs central `getDocumentAccess()`. Returns 404 when denied (preventing ID enumeration).
   * Writes a transactional `VIEW_METADATA` audit log ONLY when the caller is not the owner,
   * keeping metadata inspection distinct from file content `VIEW` events.
   */
  router.get('/:id', requireAuth, async (req: AuthRequest, res) => {
    const user = req.session?.user;
    if (!user) {
      res.status(401).json({ error: 'Unauthorized' });
      return;
    }

    const docId = String(req.params['id'] ?? '');

    try {
      const access = await getDocumentAccess(
        user.id,
        user.role === 'ADMIN',
        docId,
        authzRepo,
      );

      if (!access.ok) {
        res.status(404).json({ error: 'Document not found.' });
        return;
      }

      const metadata = await documentsRepo.getDocumentMetadata(docId);
      if (!metadata) {
        res.status(404).json({ error: 'Document not found.' });
        return;
      }

      const isOwner = metadata.ownerId === user.id;
      if (!isOwner) {
        await documentsRepo.recordAccessAudit(user.id, 'VIEW_METADATA', metadata.id, {
          resource: 'metadata',
          permission: access.permission,
        });
      }

      res.status(200).json({
        document: metadata,
        permission: access.permission,
        isOwner,
      });
    } catch (error) {
      console.error('GET /api/documents/:id failed:', error);
      res.status(500).json({ error: 'Failed to load document metadata.' });
    }
  });

  /**
   * GET /api/documents/:id/content
   * Runs central `getDocumentAccess()`. Returns 404 when denied (anti-enumeration).
   * - Inline viewing works for VIEW, DOWNLOAD, Owner, and Admin.
   * - `?download=1` requires DOWNLOAD permission (Owners and Admins always bypass).
   *   VIEW-only users receive 403.
   * Sets `Cache-Control: no-store`, `X-Content-Type-Options: nosniff`, sandbox CSP,
   * and writes a transactional `VIEW` or `DOWNLOAD` audit log.
   */
  router.get('/:id/content', requireAuth, async (req: AuthRequest, res) => {
    const user = req.session?.user;
    if (!user) {
      res.status(401).json({ error: 'Unauthorized' });
      return;
    }

    const docId = String(req.params['id'] ?? '');
    const isAdmin = user.role === 'ADMIN';
    const wantsDownload = isDownloadRequested(req.query);

    try {
      const access = await getDocumentAccess(user.id, isAdmin, docId, authzRepo);

      if (!access.ok) {
        res.status(404).json({ error: 'Document not found.' });
        return;
      }

      const doc = await documentsRepo.getDocumentContent(docId);
      if (!doc) {
        res.status(404).json({ error: 'Document not found.' });
        return;
      }

      const isOwner = doc.ownerId === user.id;
      const canDownload = isOwner || access.permission === 'DOWNLOAD';

      if (wantsDownload && !canDownload) {
        res.status(403).json({
          error: 'Forbidden: Download permission is required for this action.',
        });
        return;
      }

      if (!canDownload) {
        const preview = await generateViewOnlyPreview(
          doc.fileBytes,
          doc.mimeType,
          doc.filename,
        );
        res.setHeader('Cache-Control', 'no-store');
        res.setHeader('X-Content-Type-Options', 'nosniff');

        if (!preview.supported) {
          res.status(415).json({
            error: preview.reason,
            previewSupported: false,
          });
          return;
        }

        await documentsRepo.recordAccessAudit(user.id, 'VIEW', doc.id, {
          resource: 'preview',
          filename: doc.filename,
          sizeBytes: doc.sizeBytes,
          permission: access.permission,
          truncated: preview.truncated,
        });

        const previewExt = preview.contentType === 'image/png' ? '.png' : '.txt';
        res.setHeader('Content-Type', preview.contentType);
        res.setHeader(
          'Content-Disposition',
          buildContentDisposition('inline', `preview-${doc.filename}${previewExt}`),
        );
        res.setHeader('Content-Length', String(preview.previewBytes.length));
        res.setHeader('Content-Security-Policy', "default-src 'none'; sandbox");
        res.setHeader('X-TrustVault-Preview', 'server-generated');

        res.status(200).send(preview.previewBytes);
        return;
      }

      const auditAction: 'VIEW' | 'DOWNLOAD' = wantsDownload ? 'DOWNLOAD' : 'VIEW';
      await documentsRepo.recordAccessAudit(user.id, auditAction, doc.id, {
        resource: 'content',
        filename: doc.filename,
        sizeBytes: doc.sizeBytes,
        permission: access.permission,
      });

      const safeContentType = resolveSafeInlineMimeType(doc.mimeType);
      res.setHeader('Content-Type', safeContentType);
      res.setHeader(
        'Content-Disposition',
        buildContentDisposition(wantsDownload ? 'attachment' : 'inline', doc.filename),
      );
      res.setHeader('Content-Length', String(doc.fileBytes.length));
      res.setHeader('Cache-Control', 'no-store');
      res.setHeader('X-Content-Type-Options', 'nosniff');
      res.setHeader('Content-Security-Policy', "default-src 'none'; sandbox");

      res.status(200).send(doc.fileBytes);
    } catch (error) {
      console.error('GET /api/documents/:id/content failed:', error);
      res.status(500).json({ error: 'Failed to load document content.' });
    }
  });

  /**
   * GET /api/documents/:id/shares
   * Lists active shares (`revokedAt IS NULL`) for a document. Owner or Admin only.
   */
  router.get('/:id/shares', requireAuth, async (req: AuthRequest, res) => {
    const user = req.session?.user;
    if (!user) {
      res.status(401).json({ error: 'Unauthorized' });
      return;
    }

    const docId = String(req.params['id'] ?? '');

    try {
      const check = await requireOwnerOrAdmin(
        user.id,
        user.role === 'ADMIN',
        docId,
        authzRepo,
      );
      if (!check.ok) {
        res.status(check.status).json({ error: formatMutationAuthError(check.reason) });
        return;
      }

      const activeShares = await documentsRepo.listActiveShares(docId);
      res.status(200).json({ shares: activeShares });
    } catch (error) {
      console.error('GET /api/documents/:id/shares failed:', error);
      res.status(500).json({ error: 'Failed to load document shares.' });
    }
  });

  /**
   * POST /api/documents/:id/shares
   * Owner or Admin only (`requireOwnerOrAdmin`).
   * Accepts `{ email, permission }`, upserts Share (clearing `revokedAt` if previously revoked),
   * and writes a `SHARE` audit log atomically inside a transaction.
   */
  router.post('/:id/shares', requireAuth, async (req: AuthRequest, res) => {
    const user = req.session?.user;
    if (!user) {
      res.status(401).json({ error: 'Unauthorized' });
      return;
    }

    const docId = String(req.params['id'] ?? '');

    try {
      const check = await requireOwnerOrAdmin(
        user.id,
        user.role === 'ADMIN',
        docId,
        authzRepo,
      );
      if (!check.ok) {
        res.status(check.status).json({ error: formatMutationAuthError(check.reason) });
        return;
      }

      const email = normalizeEmail(req.body?.email);
      if (!email) {
        res.status(400).json({ error: 'A valid recipient email address is required.' });
        return;
      }

      const permission = parseSharePermission(req.body?.permission);
      if (!permission) {
        res.status(400).json({
          error: 'Permission must be either "VIEW" or "DOWNLOAD".',
        });
        return;
      }

      const targetUser = await documentsRepo.findUserByEmail(email);
      if (!targetUser) {
        res.status(404).json({ error: 'Recipient user not found.' });
        return;
      }

      if (targetUser.id === check.document.ownerId) {
        res.status(400).json({
          error: 'Cannot share a document with its owner.',
        });
        return;
      }

      if (targetUser.id === user.id && user.id !== check.document.ownerId) {
        res.status(403).json({
          error: 'Forbidden: Only the document owner can grant or upgrade your own access.',
        });
        return;
      }

      const result = await documentsRepo.upsertShareWithAudit({
        actorId: user.id,
        docId,
        targetUser,
        permission,
      });

      res.status(result.created ? 201 : 200).json({
        share: result.share,
        reactivated: result.reactivated,
      });
    } catch (error) {
      console.error('POST /api/documents/:id/shares failed:', error);
      res.status(500).json({ error: 'Failed to share document.' });
    }
  });

  /**
   * DELETE /api/documents/:id/shares/:userId
   * Owner or Admin only (`requireOwnerOrAdmin`).
   * Sets `revokedAt = new Date()` and writes a `REVOKE` audit log inside a transaction.
   */
  router.delete('/:id/shares/:userId', requireAuth, async (req: AuthRequest, res) => {
    const user = req.session?.user;
    if (!user) {
      res.status(401).json({ error: 'Unauthorized' });
      return;
    }

    const docId = String(req.params['id'] ?? '');
    const targetUserId = String(req.params['userId'] ?? '');

    try {
      const check = await requireOwnerOrAdmin(
        user.id,
        user.role === 'ADMIN',
        docId,
        authzRepo,
      );
      if (!check.ok) {
        res.status(check.status).json({ error: formatMutationAuthError(check.reason) });
        return;
      }

      if (!UUID_REGEX.test(targetUserId)) {
        res.status(400).json({ error: 'Invalid target user ID.' });
        return;
      }

      const revokedShare = await documentsRepo.revokeShareWithAudit({
        actorId: user.id,
        docId,
        targetUserId,
      });

      if (!revokedShare) {
        res.status(404).json({ error: 'Active share not found for this user.' });
        return;
      }

      res.status(200).json({
        revoked: true,
        share: revokedShare,
      });
    } catch (error) {
      console.error('DELETE /api/documents/:id/shares/:userId failed:', error);
      res.status(500).json({ error: 'Failed to revoke share.' });
    }
  });

  /**
   * DELETE /api/documents/:id
   * Owner or Admin only (`requireOwnerOrAdmin`).
   * Soft-deletes the document (`deletedAt = new Date()`) and writes a `DELETE` audit log
   * inside a single database transaction.
   */
  router.delete('/:id', requireAuth, async (req: AuthRequest, res) => {
    const user = req.session?.user;
    if (!user) {
      res.status(401).json({ error: 'Unauthorized' });
      return;
    }

    const docId = String(req.params['id'] ?? '');

    try {
      const check = await requireOwnerOrAdmin(
        user.id,
        user.role === 'ADMIN',
        docId,
        authzRepo,
      );
      if (!check.ok) {
        res.status(check.status).json({ error: formatMutationAuthError(check.reason) });
        return;
      }

      const deleted = await documentsRepo.softDeleteDocumentWithAudit({
        actorId: user.id,
        docId,
      });

      if (!deleted) {
        res.status(404).json({ error: 'Document not found.' });
        return;
      }

      res.status(200).json({
        deleted: true,
        document: deleted,
      });
    } catch (error) {
      console.error('DELETE /api/documents/:id failed:', error);
      res.status(500).json({ error: 'Failed to delete document.' });
    }
  });

  return router;
}
