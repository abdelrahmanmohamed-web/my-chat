# Group 1: Authentication & Account + Session Management + Demo Accounts & Cleanup Job

<div dir="rtl">
نظرة عامة: يغطي هذا الجزء نظام المصادقة وإدارة الحسابات (التسجيل، الدخول، الخروج، تغيير كلمة المرور)، وإدارة الجلسات النشطة وتدوير توكنات التحديث عبر كوكيز آمنة مع كشف إعادة الاستخدام وتحديد الحد الأقصى للأجهزة، بالإضافة إلى نظام الحسابات التجريبية المؤقتة لمدة 120 دقيقة ومهمة التنظيف الدورية في الخلفية.
</div>

---

## 1) Internal Details

### A) Backend Functions

#### 1. Token Utilities (`backend/src/modules/auth/auth.tokens.ts`)
- `createAccessToken(userId: string, sid: string, tokenId: string, expiresInSeconds: number): Promise<string>` (`L31-L45`):
  - Signs an `HS256` JWT using `getAccessTokenSecret()` via `jose`'s `SignJWT`.
  - Embeds `{ sid, tokenId }` in claims, sets `sub = userId`, `iss = JWT_ISSUER`, `aud = JWT_AUDIENCE`, `iat`, and `exp = ${expiresInSeconds}s`.
- `createRefreshToken(userId: string, sid: string, version: number, expiresInSeconds: number): Promise<string>` (`L56-L70`):
  - Signs an `HS256` JWT using `getRefreshTokenSecret()` with `{ sid, version }` in claims for reuse detection.
- `verifyRefreshToken(token: string): Promise<{ userId: string; sid: string; version: number } | null>` (`L78-L105`):
  - Verifies signature, `HS256`, issuer, and audience via `jwtVerify`. Validates `sub` (string), `sid` (string), and `version` (number). Returns `null` on any failure.
- `hashToken(token: string): string` (`L113-L115`):
  - Computes a `SHA-256` hex digest of the raw token so refresh tokens are never persisted in plaintext.

#### 2. Auth Middleware (`backend/src/modules/auth/auth.middleware.ts`)
- `verifyAccessToken(req: Parameters<RequestHandler>[0]): Promise<{ id: string; sid: string; tokenId: string } | null>` (`L37-L70`):
  - Reads `Authorization` header matching `/^Bearer ([^\s]+)$/i`.
  - Verifies the JWT via `jwtVerify` with `getAccessTokenSecret()` and validates `sub`, `sid`, and `tokenId`.
- `requireAuth: RequestHandler` (`L76-L91`):
  - Calls `verifyAccessToken(req)`; returns `401 Unauthorized` if `null`.
  - Calls `isAccessTokenValid(tokenData.sid, tokenData.id, tokenData.tokenId)` against MongoDB `Session` to ensure the session exists, is unexpired, and `activeAccessTokenId === tokenId`.
  - Attaches `req.user = { id: tokenData.id, sid: tokenData.sid }` and calls `next()`.

#### 3. Auth & Account Service (`backend/src/modules/auth/auth.service.ts`)
- `toPublicUser(user: PublicUserSource)` (`L81-L97`):
  - Strips `passwordHash` and internal fields. Conditionally includes `avatarUrl` (when defined) and `isDemo` / `demoExpiresAt` (ISO string) when `user.isDemo` is truthy.
- `register(input: RegistrationInput)` (`L106-L129`):
  - Checks for existing user by lowercased `email` or `username`; if found, throws an `Error` with `.code = 11000` (mapped to `409` in the route).
  - Hashes `input.password` with `argon2.argon2id`, creates the `User` document, and returns `toPublicUser(user)`.
- `login(input: CredentialsInput, meta: LoginMeta): Promise<LoginResult>` (`L134-L214`):
  - Queries `User` by lowercased `email` selecting `+passwordHash +maxSessions`.
  - Always runs `argon2.verify(hashToVerify, input.password)` using `DUMMY_PASSWORD_HASH` if the user is missing (timing-attack mitigation).
  - Rejects if user is missing, password fails, or `user.isDemo && user.demoExpiresAt <= now`.
  - If `input.revokeSessionId === "all"`, deletes all user sessions; if it's a valid `ObjectId`, deletes that specific session.
  - Counts active sessions (`expiresAt > now`). If `activeCount >= maxSessions` (default `3`), returns `{ status: "max_reached", sessions }`.
  - Calls `createSession(...)`, then runs a defensive concurrency guard (`L194-L204`) that evicts oldest sessions if concurrent logins exceeded `maxSessions`.
- `logout(userId: string, sid: string): Promise<void>` (`L219-L221`):
  - Calls `revokeSession(userId, sid)`.
- `getUserProfile(userId: string)` (`L230-L241`):
  - Fetches user profile, returns `null` if missing or expired demo account, otherwise returns `toPublicUser(user)`.
- `updateUserAvatar(userId: string, avatarUrl: string | null)` (`L246-L259`):
  - Updates `avatarUrl` on `User` and returns `toPublicUser(user)`.
- `changePassword(userId: string, currentSid: string, currentPassword: string, newPassword: string): Promise<boolean>` (`L264-L286`):
  - Verifies `currentPassword` against `passwordHash`, hashes `newPassword` with `argon2id`, saves user, and calls `revokeAllSessions(userId, currentSid)` to invalidate all other sessions.

#### 4. Session Service (`backend/src/modules/auth/sessions/session.service.ts`)
- `parseUserAgent(userAgent?: string): { device: string; defaultName: string }` (`L60-L95`):
  - Parses User-Agent string for API clients (`Postman`, `Insomnia`, `cURL`) or OS + Browser (`Windows PC`, `iPhone`, `Chrome on Windows PC`, etc.).
- `createSession(userId: string, meta: SessionMeta)` (`L101-L146`):
  - Generates `activeAccessTokenId = randomUUID()` and a new `ObjectId` for `sessionId`.
  - Creates refresh token (`version = 1`, TTL `meta.refreshTtlSeconds ?? REFRESH_TTL_SECONDS`), stores its `hashToken(refreshToken)` in `Session`, then creates and returns `{ session, accessToken, refreshToken }`.
- `rotateSessionToken(presentedToken: string): Promise<RotateResult>` (`L152-L220`):
  - Verifies `presentedToken`, validates `sid`/`userId` ObjectIds, fetches `Session` and checks ownership + `expiresAt > now`.
  - **Reuse detection**: if `payload.version < session.currentVersion`, deletes the entire session immediately (`Session.findByIdAndDelete`) and returns `{ status: "reuse" }`.
  - Verifies `hashToken(presentedToken) === session.refreshTokenHash`.
  - Increments `currentVersion += 1`, generates `newAccessTokenId`, issues a new refresh token & access token, updates `refreshTokenHash`, `activeAccessTokenId`, `lastActiveAt`, and `expiresAt`, and saves.
- `listUserSessions(userId: string, currentSid?: string): Promise<SanitizedSession[]>` (`L225-L244`):
  - Queries active sessions (`expiresAt > now`) sorted by `createdAt: -1`, setting `current: s._id.toString() === currentSid`.
- `updateSessionName(userId: string, sid: string, name: string): Promise<boolean>` (`L249-L262`):
  - Updates `name` on the matching user-owned session.
- `revokeSession(userId: string, sid: string): Promise<boolean>` (`L267-L279`):
  - Deletes a single session by `_id` and `userId`.
- `revokeAllSessions(userId: string, exceptSid?: string): Promise<number>` (`L284-L298`):
  - Deletes all user sessions, optionally excluding `exceptSid` via `$ne`.
- `isAccessTokenValid(sid: string, userId: string, tokenId: string): Promise<boolean>` (`L303-L318`):
  - Verifies session exists, belongs to `userId`, `expiresAt > now`, and `activeAccessTokenId === tokenId`.

#### 5. Demo Service & Cleanup Job (`backend/src/modules/auth/demo/demo.service.ts`)
- `getNextDemoSequence(): Promise<number>` (`L43-L51`):
  - Atomically increments `_id: "demo-user"` in `DemoCounter` via `findOneAndUpdate(..., { $inc: { seq: 1 } }, { upsert: true, returnDocument: "after" })`.
- `createDemoAccountSession(meta: LoginMeta)` (`L57-L239`):
  - Creates 3 users with `demoExpiresAt = now + 120 minutes`: `حساب تجريبي +N` (`demo_N`) and two non-loginable companions (`سارة محمود` and `يوسف خالد` with `isDemoCompanion: true`).
  - Creates 1 direct conversation with Sara and 1 group conversation (`فريق المنتج +N`) with all 3 users, inserts 6 Arabic seed messages, updates `lastMessage` on both conversations, and calls `createSession` with `refreshTtlSeconds: DEMO_TTL_SECONDS`.
- `cleanupExpiredDemoAccounts(now = new Date())` (`L245-L359`):
  - Finds expired demo users (`isDemo: true, demoExpiresAt <= now`), deletes their `Session` and `Message` docs.
  - Iterates affected conversations: deletes empty or `< 2` participant direct chats (plus their messages), and strips expired users from surviving groups (promoting a remaining member to `admin` if needed).
  - Deletes expired `User` docs and disconnects their active Socket.io connections via `io.in("user:" + id).disconnectSockets(true)`.
- `startDemoCleanupScheduler(logger: Logger, intervalMs = 5 * 60 * 1000): () => void` (`L365-L388`):
  - Runs `cleanupExpiredDemoAccounts()` immediately on startup, then schedules `setInterval` every 5 minutes (`.unref()`ed) and returns a `() => clearInterval(timer)` cleanup function.

---

### B) Frontend Functions

- **Auth Store (`frontend/src/stores/auth.store.ts`)**:
  - `useAuthStore`: In-memory-only Zustand store (never writes `accessToken` to `localStorage`/`sessionStorage`). Actions: `setSession`, `setAccessToken`, `setUser`, `clearAuth`.
  - `getAccessToken(): string | null` (`L53-L55`): Reads `accessToken` outside React components.
- **HTTP Client (`frontend/src/lib/api/http/http.client.ts`)**:
  - `isTransientAuthError(error: unknown): boolean` (`L39-L56`): Returns `true` for offline state, network errors, `5xx`, `408`, and `429` so transient failures don't wipe auth.
  - `onAuthFailure(listener: () => void): () => void` (`L105-L110`): Registers listeners invoked on definitive auth rejection.
  - `refreshSessionDetailed()` (`L116-L141`) & `refreshSession()` (`L147-L150`): Single-flight refresh using `refreshInFlight` promise and a dedicated `refreshClient` (no interceptors) to avoid 401 loops.
  - Request interceptor (`L152-L158`): Injects `Authorization: Bearer <token>`.
  - Response interceptor (`L160-L193`): On `401` for non-`SKIP_REFRESH_PATHS` with `!_retry`, sets `_retry = true`, awaits `refreshSession()`, and retries the original request.
- **Session Bootstrap (`frontend/src/app/session-bootstrap.tsx`)**:
  - `restoreSessionOnce` (`L20-L61`) & `SessionBootstrap` (`L63-L186`): Runs on mount, subscribes to `onAuthFailure` (disconnects socket, clears outbox/connection/queryClient), restores session via `refreshSessionDetailed()` + `getCurrentUser()`, and renders an offline retry screen with auto-retry on `window` `online` event if blocked by network.
- **API Services**:
  - `frontend/src/lib/api/services/auth/auth.service.ts`: `registerUser`, `loginUser`, `loginDemoUser`, `refreshAccessToken`, `logoutUser`, `getCurrentUser`, `uploadUserAvatar`, `removeUserAvatar`, `changePassword`.
  - `frontend/src/lib/api/services/auth/sessions.service.ts`: `listSessions`, `updateSessionName`, `revokeAllSessions`, `revokeSession`.
- **React Query Hooks (`frontend/src/features/auth/use-auth-mutations.ts`)**:
  - `useCurrentUserQuery`, `useLoginMutation`, `useDemoLoginMutation`, `useRegisterMutation`, `useLogoutMutation`, `useSessionsQuery`, `useRenameSessionMutation`, `useRevokeSessionMutation`, `useRevokeOtherSessionsMutation`, `useChangePasswordMutation`.

---

### C) Types, Generics & Shared Types

- **Backend**:
  - `RegistrationInput` & `CredentialsInput` (`backend/src/modules/auth/auth.schemas.ts:L32-L33`): Inferred via `z.infer<typeof ...>`.
  - `LoginResult` (`auth.service.ts:L57-L72`) & `RotateResult` (`session.service.ts:L47-L55`): Discriminated unions keyed by `status`. Uses `ReturnType<typeof toPublicUser>` to avoid duplicating the public user shape.
  - Express module augmentation (`auth.middleware.ts:L25-L29`): Adds `user?: { id: string; sid: string }` to `Express.Request`, and uses `Parameters<RequestHandler>[0]` (`L38`) for the Express 5 request type.
- **Frontend**:
  - `FieldErrors<T extends Record<string, unknown>> = Partial<Record<keyof T, string>>` (`frontend/src/features/auth/auth.utils.ts:L4-L6`): Generic helper mapping Zod issues to optional per-field error strings.
  - `isMaxSessionsReachedResponse(value: unknown): value is MaxSessionsReachedResponse` (`frontend/src/types/auth/auth.types.ts:L96-L109`): Runtime type guard for `409` conflict payloads.
  - `RetryableRequestConfig extends InternalAxiosRequestConfig` (`http.client.ts:L7-L9`): Adds `_retry?: boolean`.
- **Shared Types & OpenAPI**:
  - There is **no shared TypeScript package** between backend and frontend. Each side maintains its own types and Zod schemas (e.g., `frontend/src/types/auth/auth.schemas.ts:L4` explicitly mirrors `backend/src/modules/auth/auth.schemas.ts`).
  - `backend/scripts/generate-openapi.ts` generates `backend/docs/openapi.yaml`, and `frontend/openapi-ts.config.ts` is configured to output to `src/lib/api/generated`, **but codegen is unused** (no `generated/` directory exists).

---

## 2) Actual Usage (Endpoints & Wiring)

| Endpoint | Frontend Caller & Service | Backend Route, Middleware & Service | Response & Frontend State/UI Update |
| :--- | :--- | :--- | :--- |
| `POST /api/auth/register` | `RegisterPage.tsx:L62` -> `useRegisterMutation` -> `registerUser` (`auth.service.ts:L11`) | `auth.routes.ts:L65` (`registerRateLimiter`, `registerSchema`) -> `register()` | `201 { user }` or `409`. FE shows `toast.success` and navigates to `/login` with `state.registeredEmail`. |
| `POST /api/auth/login` | `LoginPage.tsx:L75` -> `useLoginMutation` -> `loginUser` (`auth.service.ts:L21`) | `auth.routes.ts:L118` (`loginRateLimiter`, `credentialsSchema`) -> `login()` | Sets `refreshToken` cookie, returns `200 { accessToken, tokenType, expiresIn, user }` or `409 MAX_SESSIONS_REACHED`. FE updates `QUERY_KEYS.me` & `useAuthStore.setSession`, or opens `MaxSessionsDialog`. |
| `POST /api/auth/demo` | `DemoLoginSection.tsx:L24` -> `useDemoLoginMutation` -> `loginDemoUser` (`auth.service.ts:L31`) | `auth.routes.ts:L93` (`registerRateLimiter`) -> `createDemoAccountSession()` | Sets `refreshToken` cookie (`maxAge: DEMO_TTL_MS`), returns `201`. FE updates `useAuthStore.setSession` and shows toast. |
| `POST /api/auth/refresh` | `http.client.ts:L123` (`refreshClient.post`, cookie via `withCredentials: true`) | `auth.routes.ts:L162` (`refreshRateLimiter`) -> `rotateSessionToken()` | Sets rotated cookie & returns `200 { accessToken, ... }`, or clears cookie & `401`. FE updates `useAuthStore.setAccessToken` or triggers `notifyAuthFailure()`. |
| `POST /api/auth/logout` | `use-auth-mutations.ts:L89` -> `logoutUser` (`auth.service.ts:L42`) | `auth.routes.ts:L201` -> `logout()` | Clears cookie, returns `204`. FE `finally` block cleans up Push, Drafts, Outbox, AuthStore, QueryClient, and navigates to `/login`. |
| `GET /api/auth/me` | `session-bootstrap.tsx:L45` & `useCurrentUserQuery` (`use-auth-mutations.ts:L35`) | `auth.routes.ts:L240` (`requireAuth`) -> `getUserProfile()` | Returns `200 { user }` or `401`. FE stores user in `QUERY_KEYS.me` and `useAuthStore.setUser`. |
| `POST /api/auth/change-password` | `ChangePasswordCard.tsx:L59` -> `useChangePasswordMutation` -> `changePassword` (`auth.service.ts:L72`) | `auth.routes.ts:L279` (`requireAuth`, `changePasswordSchema`) -> `changePassword()` | Returns `204` or `400`. FE invalidates `QUERY_KEYS.sessions` and shows `toast.success`. |
| `GET /api/sessions` | `SecuritySettingsPage.tsx:L36` -> `useSessionsQuery` -> `listSessions` (`sessions.service.ts:L10`) | `session.routes.ts:L28` (`requireAuth`) -> `listUserSessions()` | Returns `200 { sessions }`. FE renders `SessionCard` list. |
| `PATCH /api/sessions/:id` | `SessionCard.tsx:L49` -> `useRenameSessionMutation` -> `updateSessionName` (`sessions.service.ts:L17`) | `session.routes.ts:L36` (`requireAuth`, `updateSessionNameSchema`) -> `updateSessionName()` | Returns `200 { success: true }` or `404`. FE invalidates `QUERY_KEYS.sessions`. |
| `DELETE /api/sessions` | `SecuritySettingsPage.tsx:L199` -> `useRevokeOtherSessionsMutation` -> `revokeAllSessions` (`sessions.service.ts:L28`) | `session.routes.ts:L59` (`requireAuth`) -> `revokeAllSessions()` | Returns `200 { revoked }`. FE invalidates `QUERY_KEYS.sessions`. |
| `DELETE /api/sessions/:id` | `SessionCard.tsx:L150` -> `useRevokeSessionMutation` -> `revokeSession` (`sessions.service.ts:L40`) | `session.routes.ts:L71` (`requireAuth`) -> `revokeSession()` | Returns `204` or `404`. FE invalidates `QUERY_KEYS.sessions`. |

---

## 3) Complete Flows & Real Examples

### A) Login Flow with `409 MAX_SESSIONS_REACHED`
1. User enters `email: "ahmed@example.com"` and `password: "secret123"` in `LoginPage.tsx` (`L130-L158`) and submits (`submitLogin()` at `L55`).
2. `loginSchema.safeParse` (`L58`) validates input; `loginMutation.mutateAsync(...)` (`L75`) sends `POST /api/auth/login` via `httpClient`.
3. `auth.routes.ts:L118` validates with `credentialsSchema` and calls `login()` (`auth.service.ts:L134`).
4. `login()` verifies password via `argon2.verify`, counts `activeCount = 3 >= maxSessions (3)`, and returns `{ status: "max_reached", sessions }` (`L179`).
5. Route responds with `409 MAX_SESSIONS_REACHED` (`auth.routes.ts:L135-L142`).
6. In FE, `http.client.ts:L191` converts to `ApiError`; `extractMaxSessionsError(error)` (`LoginPage.tsx:L79`) opens `MaxSessionsDialog.tsx:L24` listing the 3 active sessions.
7. User clicks revoke on session `"674f..."`; `submitLogin("674f...")` (`LoginPage.tsx:L186`) re-sends `POST /api/auth/login` with `revokeSessionId: "674f..."`.
8. `auth.service.ts:L162` deletes session `"674f..."`, creates a new session (14-day refresh token, 840s access token), and `auth.routes.ts:L144` sets the `HttpOnly` `refreshToken` cookie.
9. `useLoginMutation.onSuccess` (`use-auth-mutations.ts:L47-L52`) populates `QUERY_KEYS.me` and `useAuthStore.setSession`, and `LoginPage.tsx:L77` navigates to `/`.

```mermaid
sequenceDiagram
  actor User
  participant LP as LoginPage & MaxSessionsDialog
  participant API as httpClient & auth.service (FE)
  participant Route as POST /api/auth/login (BE)
  participant AuthSvc as auth.service & session.service (BE)
  participant DB as MongoDB

  User->>LP: Submit email & password
  LP->>API: loginUser({ email, password })
  API->>Route: POST /api/auth/login
  Route->>AuthSvc: login(input, meta)
  AuthSvc->>DB: User.findOne + argon2.verify + Session.countDocuments
  alt activeCount >= maxSessions (3)
    AuthSvc-->>Route: { status: "max_reached", sessions }
    Route-->>API: 409 MAX_SESSIONS_REACHED
    API-->>LP: Open MaxSessionsDialog
    User->>LP: Select session to revoke
    LP->>API: loginUser({ email, password, revokeSessionId })
    API->>Route: POST /api/auth/login
    Route->>AuthSvc: login(input, meta)
    AuthSvc->>DB: Session.deleteOne + createSession()
  end
  AuthSvc-->>Route: { status: "ok", accessToken, refreshToken, user }
  Route-->>API: 200 OK + Set-Cookie: refreshToken
  API-->>LP: Update useAuthStore & QueryClient -> navigate("/")
```

### B) Session Bootstrap & Single-Flight Refresh Flow

```mermaid
sequenceDiagram
  participant SB as SessionBootstrap (FE)
  participant HC as httpClient & refreshClient (FE)
  participant Route as POST /api/auth/refresh (BE)
  participant SS as session.service (BE)
  participant DB as MongoDB (Session)

  SB->>HC: refreshSessionDetailed()
  HC->>Route: POST /api/auth/refresh (HttpOnly cookie)
  Route->>SS: rotateSessionToken(presentedToken)
  SS->>DB: Session.findById(sid)
  alt payload.version < session.currentVersion
    SS->>DB: Session.findByIdAndDelete(sid)
    SS-->>Route: { status: "reuse" }
    Route-->>HC: 401 + Clear-Cookie
    HC-->>SB: clearAuth() + notifyAuthFailure()
  else Valid token & matching hash
    SS->>DB: currentVersion += 1, save new hash & activeAccessTokenId
    SS-->>Route: { status: "ok", accessToken, refreshToken }
    Route-->>HC: 200 OK + Set-Cookie (rotated)
    HC-->>SB: setAccessToken() -> GET /api/auth/me
  end
```

### C) Demo Login & Cleanup Job Flow
1. User clicks "دخول سريع بحساب تجريبي" in `DemoLoginSection.tsx:L49`.
2. `useDemoLoginMutation` (`use-auth-mutations.ts:L60`) sends `POST /api/auth/demo`.
3. `createDemoAccountSession` (`demo.service.ts:L57`) increments `DemoCounter`, creates `حساب تجريبي +N` + 2 companions + 2 seeded conversations + 6 messages + 120-minute session.
4. Route sets cookie (`maxAge: DEMO_TTL_MS`) and returns `201`.
5. Background sweeper (`startDemoCleanupScheduler` in `server.ts:L73`) runs every 5 minutes, calling `cleanupExpiredDemoAccounts()` (`demo.service.ts:L245`) to purge expired users, sessions, messages, orphaned conversations, and disconnect active sockets.

---

## 4) Auth-Specific Deep Dive

1. **Tokens, Storage & Rotation**:
   - Access token (`HS256`, 14 min / 840s default) holds `{ sub, sid, tokenId }` and is kept **in-memory only** in `useAuthStore`.
   - Refresh token (`HS256`, 14 days default, 120 min for demo) holds `{ sub, sid, version }`, stored in an `HttpOnly`, `SameSite=Lax`, `Path=/api/auth` cookie, with only its `SHA-256` hash persisted in `Session.refreshTokenHash`.
   - Every rotation increments `currentVersion` and replaces `activeAccessTokenId`. Presenting an older version triggers immediate session deletion.
2. **Middleware**: `requireAuth` (`auth.middleware.ts:L76`) verifies both JWT signature/claims and MongoDB `Session.activeAccessTokenId` so revoked or rotated sessions fail immediately on REST calls.
3. **Logout**: Backend accepts cookie, body, or Bearer header (`auth.routes.ts:L201-L223`), deletes the session, and clears the cookie. Frontend `useLogoutMutation` (`use-auth-mutations.ts:L85`) cleans up Push, Drafts, Outbox, AuthStore, and QueryClient in a `finally` block.
4. **Password Change**: Verifies current password, hashes new password with `argon2id`, and calls `revokeAllSessions(userId, currentSid)` to keep only the current session.
5. **Max Sessions**: Configured per user (`User.maxSessions`, default `3`, range `1–10`). Exceeding it returns `409 MAX_SESSIONS_REACHED` with `sessions` list so the client can retry with `revokeSessionId` (`"all"` or a specific session ID).
6. **Demo Account TTL**: 120 minutes (`DEMO_TTL_MINUTES = 120`). Cleaned by the 5-minute sweeper plus fallback MongoDB TTL indexes on `User.demoExpiresAt` (`expireAfterSeconds: 300`), `Message.expiresAt` (`0`), and `Session.expiresAt` (`0`).

---

## 5) Unusual Patterns, Error Handling & Caveats

### Unusual Patterns
- **Timing Equalization**: `DUMMY_PASSWORD_HASH` (`auth.service.ts:L30-L35, L142`) ensures `argon2.verify` runs even for non-existent emails.
- **Separate `refreshClient` + Single-Flight `refreshInFlight`**: (`http.client.ts:L95, L116`) prevents infinite 401 loops and deduplicates concurrent refresh calls.
- **Defensive Post-Create Concurrency Guard**: (`auth.service.ts:L194-L204`) evicts excess sessions if parallel logins race past `activeCount < maxSessions`.

### Error Handling
- **Backend**: Zod validation -> `400`; duplicate email/username (`11000`) -> `409`; rate limiters -> `429`; invalid/revoked auth -> `401`.
- **Frontend**: `toApiError` (`http.errors.ts:L51`) normalizes all failures into `ApiError`. `isTransientAuthError` distinguishes network/`5xx`/`408`/`429` (shows offline retry screen without logging out) from definitive `401`/`403` rejections (triggers central logout via `notifyAuthFailure()`). `KNOWN_AUTH_ERROR_MAP` (`auth.utils.ts:L26-L43`) translates backend error strings into Arabic.

### Potential Issues / Unclear Areas
1. **Active Sockets Not Disconnected on Password Change**: `changePassword` (`auth.service.ts:L284`) revokes other sessions in MongoDB, but unlike `demo.service.ts:L347`, it does not call `io.in(...).disconnectSockets()`. Existing Socket.io connections for revoked sessions stay open until they disconnect and fail re-handshake (though REST calls fail immediately).
2. **`reuse` vs `invalid` Treated Identically in Route**: `rotateSessionToken` returns `{ status: "reuse" }` (`session.service.ts:L179`), but `auth.routes.ts:L176` handles `reuse` and `invalid` identically (`401 Invalid refresh token`) without extra security logging.
3. **Demo Refresh Rotation Extends Cookie/Session TTL to 14 Days**: `rotateSessionToken` (`session.service.ts:L197, L203`) and `auth.routes.ts:L187` use `REFRESH_TTL_SECONDS` (14 days) on refresh even for 120-minute demo accounts (though the demo account itself is still purged after 120 minutes).
