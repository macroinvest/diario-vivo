declare module 'https://www.gstatic.com/firebasejs/13.5.1/firebase-app.js' {
  export interface FirebaseApp {
    readonly name: string;
    readonly options: Record<string, unknown>;
  }
  export function initializeApp(config: Record<string, unknown>, name?: string): FirebaseApp;
}

declare module 'https://www.gstatic.com/firebasejs/13.5.1/firebase-auth.js' {
  import type { FirebaseApp } from 'https://www.gstatic.com/firebasejs/13.5.1/firebase-app.js';

  export interface UserInfo {
    readonly providerId: string;
    readonly uid: string;
    readonly displayName: string | null;
    readonly email: string | null;
    readonly phoneNumber: string | null;
    readonly photoURL: string | null;
  }

  export interface User extends UserInfo {
    readonly emailVerified: boolean;
    readonly isAnonymous: boolean;
    readonly tenantId: string | null;
    readonly providerData: UserInfo[];
    getIdToken(forceRefresh?: boolean): Promise<string>;
  }

  export interface Auth {
    readonly app: FirebaseApp;
    readonly currentUser: User | null;
  }

  export interface OAuthCredential {
    readonly providerId: string;
    readonly signInMethod: string;
    readonly idToken?: string;
    readonly accessToken?: string;
  }

  export class GoogleAuthProvider {
    setCustomParameters(customOAuthParameters: Record<string, string>): this;
    static credential(idToken?: string | null, accessToken?: string | null): OAuthCredential;
    static credentialFromResult(result: UserCredential): OAuthCredential | null;
  }

  export interface UserCredential {
    user: User;
    providerId: string | null;
  }

  export function getAuth(app?: FirebaseApp): Auth;
  export function onAuthStateChanged(
    auth: Auth,
    nextOrObserver: (user: User | null) => void,
    error?: (error: Error) => void,
    completed?: () => void
  ): () => void;
  export function signInWithPopup(auth: Auth, provider: GoogleAuthProvider): Promise<UserCredential>;
  export function signInWithCredential(auth: Auth, credential: OAuthCredential): Promise<UserCredential>;
  export function signOut(auth: Auth): Promise<void>;
}

declare module 'https://www.gstatic.com/firebasejs/13.5.1/firebase-firestore.js' {
  import type { FirebaseApp } from 'https://www.gstatic.com/firebasejs/13.5.1/firebase-app.js';

  export interface Firestore {
    readonly app: FirebaseApp;
    readonly type: string;
  }

  export interface PersistentTabManager {
    readonly _brand?: 'PersistentTabManager';
  }

  export interface FirestoreLocalCache {
    readonly _brand?: 'FirestoreLocalCache';
  }

  export interface FirestoreSettings {
    experimentalForceLongPolling?: boolean;
    experimentalAutoDetectLongPolling?: boolean;
    localCache?: FirestoreLocalCache;
    [key: string]: unknown;
  }

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  export type DocumentData = Record<string, any>;

  export interface DocumentReference<T = DocumentData> {
    readonly id: string;
    readonly path: string;
    readonly type: 'document';
    readonly _t?: T;
  }

  export interface CollectionReference<T = DocumentData> {
    readonly id: string;
    readonly path: string;
    readonly type: 'collection';
    readonly _t?: T;
  }

  export interface Query<T = DocumentData> {
    readonly type: 'query' | 'collection';
    readonly _t?: T;
  }

  export interface SnapshotMetadata {
    readonly fromCache: boolean;
    readonly hasPendingWrites: boolean;
  }

  export interface DocumentSnapshot<T = DocumentData> {
    readonly id: string;
    readonly ref: DocumentReference<T>;
    readonly metadata: SnapshotMetadata;
    exists(): boolean;
    data(): T | undefined;
  }

  export interface QueryDocumentSnapshot<T = DocumentData> extends DocumentSnapshot<T> {
    data(): T;
  }

  export interface QuerySnapshot<T = DocumentData> {
    readonly docs: Array<QueryDocumentSnapshot<T>>;
    readonly empty: boolean;
    readonly size: number;
    readonly metadata: SnapshotMetadata;
  }

  export interface WriteBatch {
    set<T = DocumentData>(ref: DocumentReference<T>, data: DocumentData, options?: { merge?: boolean }): WriteBatch;
    update(ref: DocumentReference, data: DocumentData): WriteBatch;
    delete(ref: DocumentReference): WriteBatch;
    commit(): Promise<void>;
  }

  export type QueryConstraint = Record<string, unknown>;
  export type WhereFilterOp = '<' | '<=' | '==' | '!=' | '>=' | '>' | 'array-contains' | 'in' | 'array-contains-any' | 'not-in';

  export function persistentMultipleTabManager(): PersistentTabManager;
  export function persistentLocalCache(settings?: {
    cacheSizeBytes?: number;
    tabManager?: PersistentTabManager;
  }): FirestoreLocalCache;
  export function initializeFirestore(
    app: FirebaseApp,
    settings: FirestoreSettings,
    databaseId?: string
  ): Firestore;
  export function enableNetwork(firestore: Firestore): Promise<void>;
  export function doc(firestore: Firestore, path: string, ...pathSegments: string[]): DocumentReference;
  export function doc(reference: CollectionReference, path?: string, ...pathSegments: string[]): DocumentReference;
  export function collection(firestore: Firestore, path: string, ...pathSegments: string[]): CollectionReference;
  export function getDoc(reference: DocumentReference): Promise<DocumentSnapshot>;
  export function getDocFromServer(reference: DocumentReference): Promise<DocumentSnapshot>;
  export function getDocs(query: Query): Promise<QuerySnapshot>;
  export function setDoc(reference: DocumentReference, data: Record<string, unknown>, options?: { merge?: boolean }): Promise<void>;
  export function updateDoc(reference: DocumentReference, data: Record<string, unknown>): Promise<void>;
  export function deleteDoc(reference: DocumentReference): Promise<void>;
  export function query(query: Query, ...queryConstraints: QueryConstraint[]): Query;
  export function where(fieldPath: string, opStr: WhereFilterOp, value: unknown): QueryConstraint;
  export function orderBy(fieldPath: string, directionStr?: 'asc' | 'desc'): QueryConstraint;
  export function limit(limit: number): QueryConstraint;
  export function writeBatch(firestore: Firestore): WriteBatch;
  export function serverTimestamp(): unknown;
}
