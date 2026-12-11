export type AuthMode = 'login' | 'signup';
export type WorkspaceSection = 'overview' | 'documents' | 'access' | 'audit';

export type AppLocation =
  | { page: 'landing' }
  | { page: 'auth'; mode: AuthMode }
  | {
      page: 'workspace';
      section: WorkspaceSection;
      docId?: string;
      evidenceId?: string;
    };

export function normalizePathname(rawPathname: string): string {
  const withoutTrailing = rawPathname.replace(/\/+$/, '');
  return withoutTrailing === '' ? '/' : withoutTrailing;
}

export function isWorkspacePathname(rawPathname: string): boolean {
  const p = normalizePathname(rawPathname);
  return p === '/workspace' || p.startsWith('/workspace/');
}

/**
 * Resolves a browser URL pathname into an authenticated or public route.
 * Unauthenticated visitors requesting `/workspace/*` are redirected to `/signin`.
 * Signed-in visitors requesting `/signin` or `/signup` are redirected to `/workspace`.
 */
export function resolveAppRoute(
  rawPathname: string,
  isAuthenticated: boolean,
): { location: AppLocation; canonicalPath?: string } {
  const path = normalizePathname(rawPathname);

  if (path === '/') {
    return { location: { page: 'landing' } };
  }

  if (path === '/login' || path === '/signin') {
    if (isAuthenticated) {
      return {
        location: { page: 'workspace', section: 'overview' },
        canonicalPath: '/workspace',
      };
    }
    return {
      location: { page: 'auth', mode: 'login' },
      ...(path !== '/login' ? { canonicalPath: '/login' } : {}),
    };
  }

  if (path === '/register' || path === '/signup') {
    if (isAuthenticated) {
      return {
        location: { page: 'workspace', section: 'overview' },
        canonicalPath: '/workspace',
      };
    }
    return {
      location: { page: 'auth', mode: 'signup' },
      ...(path !== '/register' ? { canonicalPath: '/register' } : {}),
    };
  }

  if (path === '/workspace' || path.startsWith('/workspace/')) {
    if (!isAuthenticated) {
      return {
        location: { page: 'auth', mode: 'login' },
        canonicalPath: '/login',
      };
    }

    if (path === '/workspace' || path === '/workspace/overview') {
      return {
        location: { page: 'workspace', section: 'overview' },
        ...(path !== '/workspace' ? { canonicalPath: '/workspace' } : {}),
      };
    }

    if (path === '/workspace/documents') {
      return { location: { page: 'workspace', section: 'documents' } };
    }

    if (path.startsWith('/workspace/documents/')) {
      const segment = path.slice('/workspace/documents/'.length);
      if (segment && !segment.includes('/')) {
        try {
          return {
            location: {
              page: 'workspace',
              section: 'documents',
              docId: decodeURIComponent(segment),
            },
          };
        } catch {
          return {
            location: { page: 'workspace', section: 'documents' },
            canonicalPath: '/workspace/documents',
          };
        }
      }
      return {
        location: { page: 'workspace', section: 'documents' },
        canonicalPath: '/workspace/documents',
      };
    }

    if (path === '/workspace/access') {
      return { location: { page: 'workspace', section: 'access' } };
    }

    if (path === '/workspace/audit') {
      return { location: { page: 'workspace', section: 'audit' } };
    }

    if (path.startsWith('/workspace/audit/')) {
      const segment = path.slice('/workspace/audit/'.length);
      if (segment && !segment.includes('/')) {
        try {
          return {
            location: {
              page: 'workspace',
              section: 'audit',
              evidenceId: decodeURIComponent(segment),
            },
          };
        } catch {
          return {
            location: { page: 'workspace', section: 'audit' },
            canonicalPath: '/workspace/audit',
          };
        }
      }
      return {
        location: { page: 'workspace', section: 'audit' },
        canonicalPath: '/workspace/audit',
      };
    }

    return {
      location: { page: 'workspace', section: 'overview' },
      canonicalPath: '/workspace',
    };
  }

  return { location: { page: 'landing' }, canonicalPath: '/' };
}

export function buildWorkspacePath(options: {
  section: WorkspaceSection;
  docId?: string;
  evidenceId?: string;
}): string {
  if (options.docId) {
    return `/workspace/documents/${encodeURIComponent(options.docId)}`;
  }
  if (options.section === 'audit' && options.evidenceId) {
    return `/workspace/audit/${encodeURIComponent(options.evidenceId)}`;
  }
  if (options.section === 'overview') return '/workspace';
  if (options.section === 'documents') return '/workspace/documents';
  if (options.section === 'access') return '/workspace/access';
  return '/workspace/audit';
}
