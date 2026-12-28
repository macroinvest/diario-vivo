import { initializeApp } from 'https://www.gstatic.com/firebasejs/13.5.1/firebase-app.js';
import { getAuth, GoogleAuthProvider } from 'https://www.gstatic.com/firebasejs/13.5.1/firebase-auth.js';
import {
  doc,
  enableNetwork,
  getDocFromServer,
  initializeFirestore,
  persistentLocalCache,
  persistentMultipleTabManager,
  type FirestoreSettings,
} from 'https://www.gstatic.com/firebasejs/13.5.1/firebase-firestore.js';
import firebaseConfig from '../firebase-applet-config.json';

const app = initializeApp(firebaseConfig);

function buildFirestoreSettings(): FirestoreSettings {
  const settings: FirestoreSettings = {
    experimentalAutoDetectLongPolling: true,
  };
  try {
    if (typeof window !== 'undefined' && typeof indexedDB !== 'undefined') {
      settings.localCache = persistentLocalCache({
        tabManager: persistentMultipleTabManager(),
      });
    }
  } catch {
    // Private browsing or sandboxed iframe without IndexedDB: fall back to in-memory cache
  }
  return settings;
}

export const db = initializeFirestore(app, buildFirestoreSettings(), firebaseConfig.firestoreDatabaseId);
export const auth = getAuth(app);
export const googleProvider = new GoogleAuthProvider();
googleProvider.setCustomParameters({ prompt: 'select_account' });

export enum OperationType {
  CREATE = 'create',
  UPDATE = 'update',
  DELETE = 'delete',
  LIST = 'list',
  GET = 'get',
  WRITE = 'write',
}

export interface FirestoreErrorInfo {
  error: string;
  operationType: OperationType;
  path: string | null;
  authInfo: {
    userId?: string | null;
    email?: string | null;
    emailVerified?: boolean | null;
    isAnonymous?: boolean | null;
    tenantId?: string | null;
    providerInfo?: {
      providerId?: string | null;
      email?: string | null;
    }[];
  };
}

export function isFirestoreOfflineError(error: unknown): boolean {
  const code = String((error as { code?: string } | null)?.code ?? '').toLowerCase();
  const msg = (error instanceof Error ? error.message : String(error ?? '')).toLowerCase();
  return (
    code === 'unavailable' ||
    msg.includes('client is offline') ||
    msg.includes("backend didn't respond") ||
    msg.includes('could not reach cloud firestore') ||
    msg.includes('failed to get document because the client is offline') ||
    msg.includes('unavailable')
  );
}

export function formatFirestoreErrorForUser(error: unknown): string {
  if (isFirestoreOfflineError(error)) {
    return 'Não foi possível conectar ao banco na nuvem (Firestore offline). Verifique sua internet, VPN ou extensão/antivírus e clique em Tentar novamente.';
  }
  const raw = error instanceof Error ? error.message : String(error ?? '');
  try {
    const parsed = JSON.parse(raw) as Partial<FirestoreErrorInfo>;
    if (parsed && typeof parsed.error === 'string') {
      if (isFirestoreOfflineError(parsed.error)) {
        return 'Não foi possível conectar ao banco na nuvem (Firestore offline). Verifique sua internet, VPN ou extensão/antivírus e clique em Tentar novamente.';
      }
      if (parsed.error.toLowerCase().includes('permission') || parsed.error.toLowerCase().includes('insufficient')) {
        return 'Sem permissão para acessar estes dados no Firebase. Confira se você está logado com a conta correta.';
      }
      return parsed.error;
    }
  } catch {
    // plain message
  }
  return raw || 'Erro ao comunicar com o Firebase.';
}

let enableNetworkInFlight: Promise<void> | null = null;
export async function ensureFirestoreOnline(): Promise<void> {
  if (!enableNetworkInFlight) {
    enableNetworkInFlight = enableNetwork(db)
      .catch(() => undefined)
      .finally(() => {
        enableNetworkInFlight = null;
      });
  }
  await enableNetworkInFlight;
}

if (typeof window !== 'undefined') {
  window.addEventListener('online', () => {
    void ensureFirestoreOnline();
  });
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') {
      void ensureFirestoreOnline();
    }
  });
}

export function handleFirestoreError(
  error: unknown,
  operationType: OperationType,
  path: string | null
): never {
  const errInfo: FirestoreErrorInfo = {
    error: error instanceof Error ? error.message : String(error),
    authInfo: {
      userId: auth.currentUser?.uid,
      email: auth.currentUser?.email,
      emailVerified: auth.currentUser?.emailVerified,
      isAnonymous: auth.currentUser?.isAnonymous,
      tenantId: auth.currentUser?.tenantId,
      providerInfo:
        auth.currentUser?.providerData?.map((provider) => ({
          providerId: provider.providerId,
          email: provider.email,
        })) || [],
    },
    operationType,
    path,
  };
  console.error('Firestore Error: ', JSON.stringify(errInfo));
  throw new Error(JSON.stringify(errInfo));
}

export async function testConnection(): Promise<void> {
  try {
    await getDocFromServer(doc(db, 'test', 'connection'));
  } catch (error) {
    if (!isFirestoreOfflineError(error)) return;
    await ensureFirestoreOnline();
    await new Promise((resolve) => setTimeout(resolve, 1200));
    try {
      await getDocFromServer(doc(db, 'test', 'connection'));
    } catch (retryError) {
      if (isFirestoreOfflineError(retryError)) {
        console.warn('Firestore temporariamente inacessível (offline). Tentando reconectar automaticamente.');
      }
    }
  }
}

export async function getFirebaseAuthHeaders(): Promise<Record<string, string>> {
  const user = auth.currentUser;
  if (!user) return {};
  try {
    const token = await user.getIdToken();
    return token ? { Authorization: `Bearer ${token}` } : {};
  } catch {
    return {};
  }
}

// Note: testConnection() stays exported for explicit diagnostics; we no longer fire an unauthenticated
// read against /test/connection on every cold boot (blocked by firestore.rules default-deny).
