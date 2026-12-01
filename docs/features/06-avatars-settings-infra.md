# Group 6: Avatar Uploads + Settings & Theme + Infrastructure, Security & OpenAPI

<div dir="rtl">
نظرة عامة: يغطي هذا الجزء الميزات الداعمة والبنية التحتية للتطبيق: رفع وضغط الصور الشخصية وصور المجموعات والتحقق من نوعها الفعلي، صفحة الإعدادات ومبدل المظهر (فاتح / داكن / تلقائي)، نقاط فحص صحة الخادم، برمجيات الأمان وتحديد المعدل ومعالجة الأخطاء، والتحقق من متغيرات البيئة وتوليد التوثيق القياسي.
</div>

---

## 1) Avatar Uploads (User & Group)

### Internal Details
- **Client Preparation (`frontend/src/lib/avatar.utils.ts`)**:
  - `ALLOWED_AVATAR_MIME_TYPES = ["image/png", "image/jpeg", "image/webp", "image/gif"]` (`L1-L6`).
  - Limits: `MAX_AVATAR_INPUT_BYTES = 10 MB` (`L11`), `MAX_AVATAR_UPLOAD_BYTES = 2 MB` (`L10`), `AVATAR_MAX_DIMENSION = 256px` (`L12`).
  - `resizeImageToAvatarBlob(file)` (`L14-L75`): Decodes image via `Image` + `URL.createObjectURL`, downscales on `<canvas>` to max `256px` keeping aspect ratio, exports PNG (if input was PNG) or JPEG (`0.85` quality). Keeps original file if smaller and `<= 2 MB`.
  - `prepareAvatarUpload(file)` (`L80-L114`): Validates MIME, non-empty, `<= 10 MB`. Skips canvas resizing for GIFs (preserves animation, must be `<= 2 MB`).
  - Note: `frontend/src/features/auth/avatar.utils.ts` (`L1-L6`) simply re-exports these symbols.
- **Server Parsing & Magic-Byte Validation (`backend/src/shared/middleware/avatar.upload.ts`)**:
  - `avatarUploadParser` (`L21-L24`): `express.raw({ type: [...SUPPORTED_AVATAR_TYPES], limit: "2mb" })`.
  - `detectImageMimeType(buffer)` (`L30-L72`): Inspects binary magic bytes (`89 50 4E 47` for PNG, `FF D8 FF` for JPEG, `GIF87a`/`GIF89a` for GIF, `RIFF....WEBP` for WebP) instead of trusting `Content-Type`.
  - `extractAvatarDataUrl(body)` (`L78-L89`): Converts validated buffer to `data:${detectedMime};base64,${body.toString("base64")}`.

### Endpoints & Wiring
- **User Avatar**:
  - `PUT /api/auth/me/avatar` -> `ProfileAvatarCard.tsx:L61` -> `useUploadAvatarMutation` -> `uploadUserAvatar` (`auth.service.ts:L51`) -> `auth.routes.ts:L249` (`requireAuth`, `avatarUploadParser`) -> `updateUserAvatar()`.
  - `DELETE /api/auth/me/avatar` -> `ProfileAvatarCard.tsx:L75` -> `useRemoveAvatarMutation` -> `removeUserAvatar` (`auth.service.ts:L67`) -> `auth.routes.ts:L269` -> `updateUserAvatar(userId, null)`.
  - Both update `QUERY_KEYS.me`, `useAuthStore.setUser`, and invalidate `QUERY_KEYS.conversations`.
- **Group Avatar**:
  - `PUT /api/conversations/:conversationId/avatar` & `DELETE /api/conversations/:conversationId/avatar` -> `GroupDetailsDialog.tsx` / `NewConversationDialog.tsx` -> `conversation.routes.ts:L280, L301` -> `updateGroupAvatar()` -> emits `conversation:updated` to all participants.

### Caveats
- Avatars are stored as Base64 data URLs inside MongoDB `User` and `Conversation` documents rather than object storage or static disk files.
- `413 Payload too large` from `express.raw` is caught by `createErrorHandler` (`error.handler.ts:L27`) and translated in `auth.utils.ts:L42`.

---

## 2) Settings & Theme

- **Security Settings Page (`frontend/src/features/auth/pages/SecuritySettingsPage.tsx`)**:
  - Route: `/settings/security` (`ProtectedRoute`).
  - Aggregates: Demo expiration banner (if `user.isDemo`), `ProfileAvatarCard`, `PushNotificationsCard`, Active Sessions card (`useSessionsQuery`, `SessionCard`, revoke all others), and `ChangePasswordCard`.
- **Theme Provider & Toggle (`frontend/src/components/theme-provider.tsx`, `theme-toggle.tsx`, `theme-context.ts`)**:
  - `ThemeProvider` (`theme-provider.tsx:L84-L160`) manages `"light" | "dark" | "system"` in `localStorage` (`key: "theme"`), listens to `prefers-color-scheme: dark` media query and cross-tab `storage` events, toggles `.dark` class and `colorScheme` on `document.documentElement`, and optionally disables CSS transitions briefly via `temporarilyDisableTransitions()` (`L41-L59`) to avoid flicker.
  - `ThemeSubMenu` (`theme-toggle.tsx:L11-L35`) renders inside the `ConversationsSidebar` account dropdown (`ConversationsSidebar.tsx:L168`).

---

## 3) Infrastructure, Security, Config & OpenAPI

### Global Middleware (`backend/src/app.ts`)
1. `trust proxy` (`L36`): Configured from `env.trustProxy` when behind a reverse proxy.
2. `applySecurityMiddleware(app)` (`security.ts:L9-L12`): Installs `helmet()` and `cors({ origin: env.frontendUrl, credentials: true })`.
3. `applyRequestLogger(app, logger)` (`request.logger.ts:L8-L53`): `pinoHttp` with `x-request-id` (or 8-char UUID), ignores `/api/health` and `/health`, redacts `authorization` and `cookie` headers (`server.ts:L31-L38`).
4. `globalApiRateLimiter` (`rate.limit.ts:L14-L18`): Applied to `/api`, `300` requests per `7` minutes (`standardHeaders: "draft-8"`). Auth routes add `loginRateLimiter` (`skipSuccessfulRequests: true`), `registerRateLimiter`, and `refreshRateLimiter` (does not count `409` concurrent refresh conflicts).
5. `cookieParser()` (`app.ts:L48`) & `express.json({ limit: "16kb" })` (`L51`).
6. `404` catch-all (`L56-L58`) & `createErrorHandler(logger)` (`error.handler.ts:L19-L33`): Maps `4xx` errors (`413` -> `"Payload too large"`, others -> `"Bad request"`) and `500` -> `"Internal server error"`.

### Health Checks (`backend/src/routes/health.routes.ts`)
- `GET /api/health` (`L8`): Returns `200 { status: "ok" }` (liveness).
- `GET /api/ready` (`L10-L15`): Checks `mongoose.connection.readyState === 1`; returns `200 { status: "ready" }` or `503 { status: "unavailable" }` (readiness).

### Environment Validation (`backend/src/config/env.schema.ts` & `env.ts`)
- `envSchema` (`env.schema.ts:L24-L170`) validates `MONGODB_URI`, `ACCESS_TOKEN_SECRET` & `REFRESH_TOKEN_SECRET` (`>= 32` bytes and must differ), `FRONTEND_URL`, `JWT_ISSUER`, `JWT_AUDIENCE`, `PORT`, `ACCESS_TTL` (default `840s`), `REFRESH_TTL_SECONDS` (default `14d`), rate limits, and optional `VAPID_*` keys (requiring all 3 together if any is set).
- `backend/scripts/check-env.ts` runs validation as a CLI check.

### OpenAPI Spec Generation (`backend/scripts/generate-openapi.ts`)
- Introspects the live Express 5 router stack (`discoverExpressRoutes`, `L168-L290`) by temporarily patching `Router.prototype.use` to capture mount prefixes.
- Converts backend Zod v4 schemas via `z.toJSONSchema(schema, { target: "openapi-3.0", io: "input" })` (`L296-L309`), combines with response/header/security definitions, validates completeness, and writes `backend/docs/openapi.yaml` (rendered statically in `backend/docs.html` via Redoc).
- Legacy `backend/swagger.ts` is dead/unused code.
