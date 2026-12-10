import { initializeApp, getApps, getApp, type FirebaseOptions } from 'firebase/app';
import {
  browserLocalPersistence,
  getAuth,
  GoogleAuthProvider,
  setPersistence,
  signInWithPopup,
  signOut,
} from 'firebase/auth';
import firebaseConfigJson from '../../firebase-applet-config.json';

function resolveFirebaseClientConfig(): FirebaseOptions {
  const env = import.meta.env;
  return {
    apiKey: env.VITE_FIREBASE_API_KEY || firebaseConfigJson.apiKey,
    authDomain: env.VITE_FIREBASE_AUTH_DOMAIN || firebaseConfigJson.authDomain,
    projectId: env.VITE_FIREBASE_PROJECT_ID || firebaseConfigJson.projectId,
    storageBucket: env.VITE_FIREBASE_STORAGE_BUCKET || firebaseConfigJson.storageBucket,
    messagingSenderId:
      env.VITE_FIREBASE_MESSAGING_SENDER_ID || firebaseConfigJson.messagingSenderId,
    appId: env.VITE_FIREBASE_APP_ID || firebaseConfigJson.appId,
    ...(env.VITE_FIREBASE_MEASUREMENT_ID || firebaseConfigJson.measurementId
      ? {
          measurementId:
            env.VITE_FIREBASE_MEASUREMENT_ID || firebaseConfigJson.measurementId,
        }
      : {}),
  };
}

const app = getApps().length ? getApp() : initializeApp(resolveFirebaseClientConfig());
export const auth = getAuth(app);

if (typeof window !== 'undefined') {
  void setPersistence(auth, browserLocalPersistence).catch((err) => {
    console.error('Failed to configure Firebase Auth local persistence:', err);
  });
}

export const googleAuthProvider = new GoogleAuthProvider();
googleAuthProvider.setCustomParameters({ prompt: 'select_account' });

export const signInWithGoogle = () => signInWithPopup(auth, googleAuthProvider);
export const logOut = () => signOut(auth);

export async function getFirebaseIdToken(forceRefresh = false): Promise<string | null> {
  await auth.authStateReady();
  const user = auth.currentUser;
  if (!user) {
    return null;
  }
  return user.getIdToken(forceRefresh);
}

export async function authFetch(input: string, init: RequestInit = {}): Promise<Response> {
  const token = await getFirebaseIdToken();
  if (!token) {
    throw new Error('User must be signed in.');
  }
  const headers = new Headers(init.headers);
  headers.set('Authorization', `Bearer ${token}`);
  if (typeof init.body === 'string' && !headers.has('Content-Type')) {
    headers.set('Content-Type', 'application/json');
  }
  return fetch(input, { ...init, headers, credentials: 'same-origin' });
}
