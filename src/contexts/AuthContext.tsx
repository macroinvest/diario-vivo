import React, { createContext, useContext, useEffect, useState } from 'react';
import {
  GoogleAuthProvider,
  onAuthStateChanged,
  signInWithCredential,
  signInWithPopup,
  signOut,
  type User,
} from 'https://www.gstatic.com/firebasejs/13.5.1/firebase-auth.js';
import { doc, getDoc, serverTimestamp, setDoc } from 'https://www.gstatic.com/firebasejs/13.5.1/firebase-firestore.js';
import {
  auth,
  db,
  ensureFirestoreOnline,
  googleProvider,
  handleFirestoreError,
  isFirestoreOfflineError,
  OperationType,
} from '../firebase.ts';
import type { ThemeMode } from '../types/diario.ts';
import { getDesktopApi } from '../utils/desktopBridge.ts';

function formatGoogleAuthError(err: unknown): string {
  const raw = err instanceof Error ? err.message : String(err ?? '');
  const code = (err as { code?: string } | null)?.code ?? '';
  const combined = `${code} ${raw}`.toLowerCase();

  if (combined.includes('popup-blocked')) {
    return 'O navegador bloqueou o pop-up do Google. Permita pop-ups para este site e tente novamente.';
  }
  if (combined.includes('cancelled-popup-request')) {
    return 'Outra janela de login já está aberta. Feche-a e tente novamente.';
  }
  if (combined.includes('unauthorized-domain')) {
    return 'Este domínio ainda não está autorizado no Firebase Authentication.';
  }
  if (combined.includes('access_denied') || combined.includes('access denied')) {
    return 'Acesso negado pelo Google. Aguarde alguns instantes e tente novamente com sua conta Google.';
  }
  return raw || 'Falha ao autenticar com Google.';
}

interface AuthContextValue {
  user: User | null;
  authReady: boolean;
  signingIn: boolean;
  waitingExternalAuth: boolean;
  authError: string | null;
  loginWithGoogle: () => Promise<void>;
  cancelLogin: () => void;
  logout: () => Promise<void>;
}

const AuthContext = createContext<AuthContextValue | null>(null);

export function AuthProvider({ children }: { children: React.ReactNode }) {
  const [user, setUser] = useState<User | null>(null);
  const [authReady, setAuthReady] = useState(false);
  const [signingIn, setSigningIn] = useState(false);
  const [waitingExternalAuth, setWaitingExternalAuth] = useState(false);
  const [authError, setAuthError] = useState<string | null>(null);

  useEffect(() => {
    let authSeq = 0;
    const unsub = onAuthStateChanged(auth, async (nextUser) => {
      const seq = ++authSeq;
      try {
        if (nextUser && nextUser.emailVerified) {
          await nextUser.getIdToken(false).catch(() => undefined);
          const profileRef = doc(db, 'users', nextUser.uid);
          const ensureProfile = async () => {
            const snap = await getDoc(profileRef);
            if (!snap.exists()) {
              const currentTheme: ThemeMode = document.documentElement.classList.contains('dark') ? 'dark' : 'light';
              await setDoc(profileRef, {
                ownerId: nextUser.uid,
                displayName: (nextUser.displayName || nextUser.email?.split('@')[0] || 'Trader').slice(0, 120),
                email: (nextUser.email || '').slice(0, 200),
                activeWorkspaceId: null,
                theme: currentTheme,
                createdAt: serverTimestamp(),
                updatedAt: serverTimestamp(),
              });
            }
          };
          try {
            await ensureProfile();
          } catch (err) {
            if (isFirestoreOfflineError(err)) {
              await ensureFirestoreOnline();
              await new Promise((resolve) => setTimeout(resolve, 1200));
              try {
                await ensureProfile();
              } catch (retryErr) {
                if (isFirestoreOfflineError(retryErr)) {
                  console.warn('Perfil do usuário aguardando reconexão com o Firestore.');
                } else {
                  handleFirestoreError(retryErr, OperationType.WRITE, `users/${nextUser.uid}`);
                }
              }
            } else {
              handleFirestoreError(err, OperationType.WRITE, `users/${nextUser.uid}`);
            }
          }
        }
        if (seq === authSeq) {
          setUser(nextUser);
        }
      } catch (err) {
        if (!isFirestoreOfflineError(err)) {
          console.error(err);
        }
        if (seq === authSeq) {
          setUser(nextUser);
        }
      } finally {
        if (seq === authSeq) {
          setAuthReady(true);
        }
      }
    });
    return unsub;
  }, []);

  const loginWithGoogle = async () => {
    setAuthError(null);
    setSigningIn(true);
    const desktopApi = getDesktopApi();
    try {
      if (desktopApi?.startGoogleSignIn) {
        setWaitingExternalAuth(true);
        const res = await desktopApi.startGoogleSignIn();
        setWaitingExternalAuth(false);
        if (!res.ok) {
          if (res.error && res.error !== 'Login cancelado.') {
            setAuthError(formatGoogleAuthError(res.error));
          }
          return;
        }
        const credential = GoogleAuthProvider.credential(res.idToken || null, res.accessToken || null);
        await signInWithCredential(auth, credential);
        return;
      }
      await signInWithPopup(auth, googleProvider);
    } catch (err) {
      const code = String((err as { code?: string } | null)?.code ?? '');
      if (!code.includes('popup-closed-by-user')) {
        setAuthError(formatGoogleAuthError(err));
      }
    } finally {
      setWaitingExternalAuth(false);
      setSigningIn(false);
    }
  };

  const cancelLogin = () => {
    const desktopApi = getDesktopApi();
    if (desktopApi?.cancelGoogleSignIn) {
      void desktopApi.cancelGoogleSignIn();
    }
    setWaitingExternalAuth(false);
    setSigningIn(false);
  };

  const logout = async () => {
    await signOut(auth);
  };

  return (
    <AuthContext.Provider
      value={{
        user,
        authReady,
        signingIn,
        waitingExternalAuth,
        authError,
        loginWithGoogle,
        cancelLogin,
        logout,
      }}
    >
      {children}
    </AuthContext.Provider>
  );
}

export function useAuth(): AuthContextValue {
  const ctx = useContext(AuthContext);
  if (!ctx) throw new Error('useAuth must be used within AuthProvider');
  return ctx;
}
