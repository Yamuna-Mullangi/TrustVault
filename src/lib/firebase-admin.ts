import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  cert,
  getApp,
  getApps,
  initializeApp,
  type App,
  type ServiceAccount,
} from 'firebase-admin/app';
import { getAuth, type Auth, type DecodedIdToken } from 'firebase-admin/auth';

interface RawServiceAccount {
  project_id?: string;
  client_email?: string;
  private_key?: string;
  projectId?: string;
  clientEmail?: string;
  privateKey?: string;
}

interface FirebaseClientConfig {
  projectId?: string;
}

export class FirebaseAdminConfigError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'FirebaseAdminConfigError';
  }
}

let cachedAdminApp: App | null = null;
let cachedAdminAuth: Auth | null = null;

function loadConfiguredProjectId(): string | undefined {
  if (process.env['FIREBASE_PROJECT_ID']) {
    return process.env['FIREBASE_PROJECT_ID'].trim();
  }

  const configPath = path.resolve(
    path.dirname(fileURLToPath(import.meta.url)),
    '../../firebase-applet-config.json',
  );
  if (fs.existsSync(configPath)) {
    try {
      const raw = fs.readFileSync(configPath, 'utf8');
      const parsed = JSON.parse(raw) as FirebaseClientConfig;
      return parsed.projectId;
    } catch {
      return undefined;
    }
  }

  return undefined;
}

export function parseFirebaseServiceAccountJson(rawJson: string): ServiceAccount {
  let parsed: RawServiceAccount;
  try {
    parsed = JSON.parse(rawJson) as RawServiceAccount;
  } catch (error) {
    throw new FirebaseAdminConfigError(
      'FIREBASE_SERVICE_ACCOUNT_JSON is not valid JSON.',
    );
  }

  const projectId = (parsed.project_id ?? parsed.projectId ?? '').trim();
  const clientEmail = (parsed.client_email ?? parsed.clientEmail ?? '').trim();
  const rawPrivateKey = parsed.private_key ?? parsed.privateKey ?? '';
  const privateKey = rawPrivateKey.replace(/\\n/g, '\n').trim();

  if (!projectId || !clientEmail || !privateKey) {
    throw new FirebaseAdminConfigError(
      'FIREBASE_SERVICE_ACCOUNT_JSON must contain project_id, client_email, and private_key.',
    );
  }

  if (!privateKey.includes('BEGIN PRIVATE KEY')) {
    throw new FirebaseAdminConfigError(
      'FIREBASE_SERVICE_ACCOUNT_JSON contains an invalid private_key.',
    );
  }

  return {
    projectId,
    clientEmail,
    privateKey,
  };
}

export function getFirebaseAdminAuth(): Auth {
  if (cachedAdminAuth) {
    return cachedAdminAuth;
  }

  if (getApps().length > 0) {
    cachedAdminApp = getApp();
    cachedAdminAuth = getAuth(cachedAdminApp);
    return cachedAdminAuth;
  }

  const rawServiceAccount = process.env['FIREBASE_SERVICE_ACCOUNT_JSON']?.trim();
  if (!rawServiceAccount) {
    throw new FirebaseAdminConfigError(
      'Firebase Admin SDK is not configured. Set FIREBASE_SERVICE_ACCOUNT_JSON in the server environment.',
    );
  }

  const serviceAccount = parseFirebaseServiceAccountJson(rawServiceAccount);
  const configuredProjectId = loadConfiguredProjectId();
  if (
    configuredProjectId &&
    serviceAccount.projectId &&
    configuredProjectId !== serviceAccount.projectId
  ) {
    console.warn(
      `Firebase project mismatch: FIREBASE_SERVICE_ACCOUNT_JSON is for "${serviceAccount.projectId}" while client config specifies "${configuredProjectId}".`,
    );
  }

  cachedAdminApp = initializeApp({
    credential: cert(serviceAccount),
    projectId: serviceAccount.projectId,
  });
  cachedAdminAuth = getAuth(cachedAdminApp);
  return cachedAdminAuth;
}

export async function verifyFirebaseIdToken(token: string): Promise<DecodedIdToken> {
  const auth = getFirebaseAdminAuth();
  return auth.verifyIdToken(token, true);
}
