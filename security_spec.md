# Security Specification — Diário Vivo Cloud

## 1. Data Invariants
1. **Strict Tenant Isolation**: Every document lives under `/users/{userId}` and carries an immutable `ownerId` matching `request.auth.uid`.
2. **Verified Identity**: All writes require `request.auth != null && request.auth.token.email_verified == true`.
3. **Referential Integrity**: Creating an `Operation`, `Execution`, or `Checkin` verifies that the referenced `workspaceId` exists under `/users/{userId}/workspaces/{workspaceId}`.
4. **No Shadow Fields**: `create` enforces `hasAll` + `hasOnly` matching `firebase-blueprint.json`; `update` enforces action-scoped `diff().affectedKeys().hasOnly(...)` wrapped inside `isValid[Entity](incoming())`.
5. **Temporal Integrity**: `createdAt` and `updatedAt` are validated against `request.time`. `createdAt` and `ownerId` are immutable on update.
6. **Size & Type Hardening**: All document IDs match `^[a-zA-Z0-9_\\-]+$` and are `<= 128` chars. Strings and lists enforce strict `.size()` limits (and first-element type check on lists). Zero media/base64 blobs allowed in Firestore.

## 2. Dirty Dozen Attack Payloads (Expected: PERMISSION_DENIED)
1. **Cross-user read**: User B attempts `get /users/userA/operations/op_1`.
2. **Cross-user write**: User B attempts `create /users/userA/workspaces/ws_evil`.
3. **Owner spoofing**: User A creates `/users/userA/operations/op_2` with `ownerId: "userB"`.
4. **Shadow field injection**: User A creates `/users/userA` with `{ ..., isAdmin: true }`.
5. **Unverified email write**: Token with `email_verified: false` attempts `create /users/userA/workspaces/ws_1`.
6. **ID poisoning**: User A creates `/users/userA/operations/` with ID containing spaces/slashes or >128 chars.
7. **Timestamp forgery**: User A creates an operation with `createdAt: "2020-01-01T00:00:00Z"` instead of `serverTimestamp()`.
8. **Immutable owner tampering**: User A updates an operation changing `ownerId` or `createdAt`.
9. **Orphaned operation**: User A creates an operation referencing a nonexistent `workspaceId`.
10. **Invalid enum injection**: User A updates an operation with `kind: "HACKED"` or `mode: "ADMIN"`.
11. **Oversized note payload**: User A writes `nota` with > 4000 characters.
12. **Blanket list query**: User B runs `list /users/userA/operations` without ownership matching `request.auth.uid`.
