# Project Map — My-Chat (نجوى)

---

## 1) Overview

<div dir="rtl">
تطبيق محادثات فورية متكامل يدعم المحادثات الفردية والجماعية، وتتبع الحضور ومؤشرات الكتابة وحالة القراءة لحظياً، مع دعم العمل دون اتصال عبر صندوق صادر مؤقت وإشعارات الويب التقدمية. المشروع مبني لأغراض تعليمية بواجهة عربية كاملة تدعم الاتجاه من اليمين لليسار، مع وضع حسابات تجريبية مؤقتة يتم تنظيفها تلقائياً.
</div>

### Tech Stack
- **Languages & Runtime**: TypeScript (frontend & backend), Node.js (`>=24 <25`, ESM).
- **Frameworks**:
  - Backend: Express 5, Socket.io
  - Frontend: React 19, React Router 8
- **Database**: MongoDB via Mongoose 9.
- **Backend Core Libraries**: `jose` (JWT), `argon2` (password hashing), `zod` v4 (validation), `web-push` (Web Push), `pino` / `pino-http` (logging), `helmet`, `cors`, `express-rate-limit`, `cookie-parser`.
- **Frontend Core Libraries**: `@tanstack/react-query` (server state), `zustand` (local state), `axios` (HTTP client), `socket.io-client` (realtime), Tailwind CSS v4, `shadcn` / `@base-ui/react` / `lucide-react` / `sonner`, `react-virtuoso`, `next-themes`, `date-fns`, Workbox (`vite-plugin-pwa`).
- **Build, Test & Quality Tools**: Vite 8, `tsx`, `tsc`, Vitest, Testing Library, MSW, ESLint, Prettier, Husky, `lint-staged`, `concurrently`, `@hey-api/openapi-ts`.

---

## 2) Project Tree

### Directory Structure

```text
.
├── .husky/                     # Git hooks (pre-commit formatting via lint-staged)
├── backend/                    # Backend workspace (REST API + Socket.io + MongoDB)
│   ├── docs/                   # Generated OpenAPI 3.0.3 spec (openapi.yaml)
│   ├── scripts/                # Environment check & OpenAPI generator scripts
│   ├── src/                    # Backend source code
│   │   ├── config/             # Env parsing/validation & auth configuration
│   │   ├── infrastructure/     # MongoDB connection, Socket.io server, auth & presence
│   │   ├── modules/            # Domain modules
│   │   │   ├── auth/           # Auth, ephemeral demo accounts (demo/), sessions (sessions/)
│   │   │   ├── conversations/  # Direct/group conversations, participants, user search
│   │   │   ├── messages/       # Messaging, pagination, read receipts, push fan-out
│   │   │   ├── push/           # Web Push subscriptions & VAPID delivery
│   │   │   └── users/          # User Mongoose model
│   │   ├── routes/             # Top-level API router aggregator & health endpoints
│   │   ├── shared/             # Shared Express middleware (upload, error, rate-limit, security, logger)
│   │   └── types/              # Shared backend TypeScript definitions (Socket.io events)
│   └── tests/                  # Vitest integration/unit tests & Node smoke test
├── frontend/                   # Frontend workspace (React + Vite + PWA)
│   ├── .agents/                # AI agent skills/instructions (react-virtuoso, shadcn)
│   ├── public/                 # Static assets, PWA icons, screenshots, robots.txt, .well-known
│   └── src/                    # Frontend source code
│       ├── app/                # App shell, providers, router, route guards, session bootstrap
│       ├── components/         # Shared UI components, theme toggle/provider, shadcn ui/
│       ├── features/           # Feature modules (auth, chat, connection, conversations, notifications)
│       ├── lib/                # HTTP client, API services, Socket.io client/handlers, date/avatar utils
│       ├── stores/             # Zustand stores (auth, connection, drafts, outbox, presence, typing)
│       ├── test/               # Vitest + Testing Library + MSW + fake-socket tests
│       └── types/              # Frontend TypeScript types & Zod schemas
└── docs/                       # Project documentation
```

### Entry Points
- **Backend**: `backend/src/server.ts` — connects to MongoDB, starts the demo account cleanup scheduler, creates the HTTP server with `createApp()` from `backend/src/app.ts`, initializes Socket.io via `initSocketServer()`, and manages graceful shutdown (`SIGINT`/`SIGTERM`).
- **Frontend**: `frontend/src/main.tsx` — registers the PWA Service Worker via `registerSW({ immediate: true })` and renders `<App />` from `frontend/src/app/App.tsx`.

---

## 3) Feature Inventory

### 1. Authentication & Account
- **Summary**: User registration, login, HttpOnly refresh token rotation, logout, current profile retrieval, and password change.
- **Backend Files**: `backend/src/modules/auth/auth.routes.ts`, `auth.service.ts`, `auth.schemas.ts`, `auth.tokens.ts`, `auth.middleware.ts`, `backend/src/config/auth-config.ts`.
- **Frontend Files**: `frontend/src/features/auth/pages/LoginPage.tsx`, `RegisterPage.tsx`, `use-auth-mutations.ts`, `auth.utils.ts`, `AuthShell.tsx`, `PasswordInput.tsx`, `ChangePasswordCard.tsx`, `frontend/src/app/session-bootstrap.tsx`, `route-guards.tsx`, `frontend/src/stores/auth.store.ts`, `frontend/src/lib/api/services/auth/auth.service.ts`, `frontend/src/lib/api/http/http.client.ts`.
- **Endpoints**:
  - `POST /api/auth/register`
  - `POST /api/auth/login`
  - `POST /api/auth/refresh`
  - `POST /api/auth/logout`
  - `GET /api/auth/me`
  - `POST /api/auth/change-password`
- **DB Models**: `User`, `Session`.
- **Status**: Complete.

### 2. Demo Accounts & Cleanup Job
- **Summary**: Creates sequentially numbered ephemeral Arabic demo accounts (120-minute TTL) pre-seeded with direct/group conversations, plus a background sweeper (`setInterval` every 5 minutes) and MongoDB TTL indexes for cascading cleanup.
- **Backend Files**: `backend/src/modules/auth/demo/demo.service.ts`, `backend/src/modules/auth/auth.routes.ts`, `backend/src/server.ts`.
- **Frontend Files**: `frontend/src/features/auth/components/DemoLoginSection.tsx`, `frontend/src/features/auth/pages/SecuritySettingsPage.tsx`, `frontend/src/features/auth/use-auth-mutations.ts`.
- **Endpoints**: `POST /api/auth/demo`.
- **DB Models**: `User`, `Session`, `Conversation`, `Message`, `DemoCounter`.
- **Status**: Complete.

### 3. Session Management
- **Summary**: Lists active device sessions, renames sessions, revokes individual or all other sessions, and handles `409 MAX_SESSIONS_REACHED` during login.
- **Backend Files**: `backend/src/modules/auth/sessions/session.routes.ts`, `session.service.ts`, `session.model.ts`.
- **Frontend Files**: `frontend/src/features/auth/pages/SecuritySettingsPage.tsx`, `SessionCard.tsx`, `SessionDeviceIcon.tsx`, `MaxSessionsDialog.tsx`, `frontend/src/lib/api/services/auth/sessions.service.ts`.
- **Endpoints**:
  - `GET /api/sessions`
  - `PATCH /api/sessions/:id`
  - `DELETE /api/sessions` (supports `?exceptCurrent=true`)
  - `DELETE /api/sessions/:id`
- **DB Models**: `Session`, `User`.
- **Status**: Complete.

### 4. Avatar Uploads (User & Group)
- **Summary**: Client-side image preparation/compression and server-side raw binary upload (2 MB limit) with magic-byte validation (`PNG`, `JPEG`, `WebP`, `GIF`), stored as Base64 data URLs.
- **Backend Files**: `backend/src/shared/middleware/avatar.upload.ts`, `backend/src/modules/auth/auth.routes.ts`, `backend/src/modules/conversations/conversation.routes.ts`.
- **Frontend Files**: `frontend/src/features/auth/components/ProfileAvatarCard.tsx`, `frontend/src/features/auth/avatar.utils.ts`, `frontend/src/lib/avatar.utils.ts`, `frontend/src/features/conversations/components/GroupDetailsDialog.tsx`.
- **Endpoints**:
  - `PUT /api/auth/me/avatar`
  - `DELETE /api/auth/me/avatar`
  - `PUT /api/conversations/:conversationId/avatar`
  - `DELETE /api/conversations/:conversationId/avatar`
- **WebSocket Events**: `conversation:updated` (for group avatar changes).
- **DB Models**: `User`, `Conversation`.
- **Status**: Complete.

### 5. User Search & Batch Profiles
- **Summary**: Searches users by username/email to start chats, and batch-fetches public profiles for group participant lists.
- **Backend Files**: `backend/src/modules/conversations/conversation.routes.ts`, `conversation.service.ts`, `conversation.schemas.ts`.
- **Frontend Files**: `frontend/src/lib/api/services/users/users.service.ts`, `frontend/src/features/conversations/components/NewConversationDialog.tsx`, `GroupDetailsDialog.tsx`.
- **Endpoints**:
  - `GET /api/users/search`
  - `POST /api/users/batch`
- **DB Models**: `User`.
- **Status**: Complete.

### 6. Conversations Management
- **Summary**: Lists visible conversations ordered by activity, creates/restores direct chats, creates group chats, updates metadata (name/avatar), and hides conversations per user.
- **Backend Files**: `backend/src/modules/conversations/conversation.routes.ts`, `conversation.service.ts`, `conversation.schemas.ts`, `conversation.access.ts`, `conversation.model.ts`.
- **Frontend Files**: `frontend/src/features/conversations/use-conversations.ts`, `conversations.cache.ts`, `ConversationsSidebar.tsx`, `ConversationListItem.tsx`, `ConversationAvatar.tsx`, `NewConversationDialog.tsx`, `EditConversationDialog.tsx`, `frontend/src/lib/api/services/conversations/conversations.service.ts`.
- **Endpoints**:
  - `GET /api/conversations`
  - `POST /api/conversations`
  - `POST /api/conversations/:conversationId/hide`
  - `PATCH /api/conversations/:conversationId`
- **WebSocket Events**: `conversation:created`, `conversation:updated`.
- **DB Models**: `Conversation`, `User`.
- **Status**: Complete.

### 7. Group Participants & Admin Roles
- **Summary**: Adds/removes group members, handles leaving groups (auto-promoting oldest member if last admin leaves, or deleting empty groups), and changes participant roles (`admin` / `member`).
- **Backend Files**: `backend/src/modules/conversations/conversation.routes.ts`, `conversation.service.ts`, `conversation.access.ts`.
- **Frontend Files**: `frontend/src/features/conversations/components/GroupDetailsDialog.tsx`, `use-conversations.ts`, `conversations.cache.ts`.
- **Endpoints**:
  - `POST /api/conversations/:conversationId/participants`
  - `DELETE /api/conversations/:conversationId/participants/:userId`
  - `POST /api/conversations/:conversationId/leave`
  - `PATCH /api/conversations/:conversationId/participants/:userId/role`
- **WebSocket Events**: `participant:added`, `participant:removed`, `participant:role_changed`, `conversation:created`.
- **DB Models**: `Conversation`.
- **Status**: Complete.

### 8. Messaging, Outbox & Drafts
- **Summary**: Cursor-paginated message history, sending via Socket.io or REST with `clientId` idempotency, persistent/in-memory outbox retry queue when offline, and per-conversation draft persistence.
- **Backend Files**: `backend/src/modules/messages/message.routes.ts`, `message.service.ts`, `message.schemas.ts`, `message.notifications.ts`, `message.model.ts`, `backend/src/infrastructure/socket.events.ts`.
- **Frontend Files**: `frontend/src/features/chat/pages/ChatWorkspacePage.tsx`, `ChatPane.tsx`, `ChatEmptyState.tsx`, `MessageComposer.tsx`, `MessageItem.tsx`, `MessageContent.tsx`, `MessageStatusIcon.tsx`, `use-messages.ts`, `messages.cache.ts`, `chat.utils.ts`, `frontend/src/stores/outbox.store.ts`, `drafts.store.ts`, `frontend/src/lib/socket/resilience.ts`, `frontend/src/lib/api/services/messages/messages.service.ts`.
- **Endpoints**:
  - `GET /api/conversations/:conversationId/messages`
  - `POST /api/conversations/:conversationId/messages`
- **WebSocket Events**: `join:conversation`, `leave:conversation`, `message:send`, `message:new`.
- **DB Models**: `Message`, `Conversation`.
- **Status**: Complete.

### 9. Read Receipts & Unread Count
- **Summary**: Marks messages as read, broadcasts read updates in real time, tracks local unread counts, and updates `document.title` with total unread count.
- **Backend Files**: `backend/src/modules/messages/message.routes.ts`, `message.service.ts`, `backend/src/infrastructure/socket.events.ts`.
- **Frontend Files**: `frontend/src/features/chat/use-unread-title.ts`, `frontend/src/lib/socket/handlers.ts`, `resilience.ts`, `frontend/src/features/conversations/conversations.cache.ts`.
- **Endpoints**: `PATCH /api/conversations/:conversationId/messages/:messageId/read`.
- **WebSocket Events**: `message:read`, `message:read_update`.
- **DB Models**: `Conversation` (`participants.$.lastReadMessageId`), `Message`.
- **Status**: Complete.

### 10. Typing Indicators & Presence
- **Summary**: Broadcasts typing indicators within conversation rooms and online/offline presence scoped to shared direct-conversation participants (stored in server memory).
- **Backend Files**: `backend/src/infrastructure/socket.events.ts`, `socket.presence.ts`.
- **Frontend Files**: `frontend/src/features/chat/use-typing-sender.ts`, `TypingIndicator.tsx`, `frontend/src/stores/typing.store.ts`, `presence.store.ts`.
- **WebSocket Events**: `typing:start`, `typing:stop`, `user:typing`, `user:status`.
- **DB Models**: `Conversation` (for looking up direct chat counterparts).
- **Status**: Complete (single-instance in-memory presence).

### 11. Realtime Connection & Resilience
- **Summary**: Manages Socket.io lifecycle, connection status indicator/banner, automatic JWT refresh on expired token `connect_error`, room re-joining, and outbox flushing on reconnect.
- **Backend Files**: `backend/src/infrastructure/socket.ts`, `socket.auth.ts`.
- **Frontend Files**: `frontend/src/features/connection/RealtimeProvider.tsx`, `ConnectivityBanner.tsx`, `ConnectionStatusIndicator.tsx`, `socket-context.ts`, `use-conversation-room.ts`, `frontend/src/lib/socket/client.ts`, `events.ts`, `handlers.ts`, `resilience.ts`, `frontend/src/stores/connection.store.ts`.
- **WebSocket Events**: Built-in `connect`, `disconnect`, `connect_error`, `reconnect_attempt` + `join:conversation`, `leave:conversation`.
- **DB Models**: `Session` (handshake validation).
- **Status**: Complete.

### 12. Web Push Notifications & PWA
- **Summary**: VAPID-based Web Push subscription management, non-blocking background push dispatch on new messages, and Workbox Service Worker handling caching, push display, and notification clicks.
- **Backend Files**: `backend/src/modules/push/push.routes.ts`, `push.service.ts`, `push.schemas.ts`, `push.model.ts`, `backend/src/modules/messages/message.notifications.ts`.
- **Frontend Files**: `frontend/src/features/notifications/PushNotificationsCard.tsx`, `use-push-notifications.ts`, `push.utils.ts`, `frontend/src/lib/api/services/push/push.service.ts`, `frontend/src/sw.ts`, `frontend/vite.config.ts`.
- **Endpoints**:
  - `GET /api/push/vapid-public-key`
  - `POST /api/push/subscriptions`
  - `DELETE /api/push/subscriptions`
- **DB Models**: `PushSubscription`, `User`.
- **Status**: Complete (requires VAPID env vars).

### 13. Settings & Theme
- **Summary**: Security settings page (`/settings/security`) aggregating avatar, push notifications, active sessions, and password change, plus sidebar theme switcher (light / dark / system).
- **Backend Files**: None dedicated (uses auth, sessions, and push routes).
- **Frontend Files**: `frontend/src/features/auth/pages/SecuritySettingsPage.tsx`, `frontend/src/components/theme-provider.tsx`, `theme-toggle.tsx`, `theme-context.ts`.
- **Status**: Complete (cross-cutting UI feature).

### 14. Health Checks & OpenAPI Sync
- **Summary**: Liveness/readiness endpoints and automated OpenAPI 3.0.3 YAML generator from Express routes and Zod schemas.
- **Backend Files**: `backend/src/routes/health.routes.ts`, `backend/scripts/generate-openapi.ts`, `backend/scripts/check-env.ts`, `backend/docs/openapi.yaml`, `backend/docs.html`.
- **Frontend Files**: `frontend/openapi-ts.config.ts`.
- **Endpoints**:
  - `GET /api/health`
  - `GET /api/ready`
- **Status**: Health checks and `generate:openapi` are complete; frontend `gen:api` codegen (`src/lib/api/generated`) is configured but unused.

> **Note**: There are no global admin dashboard, email service, or non-avatar file/media message attachment features in this project.

---

## 4) Relationships & Shared Code

### Feature Dependencies
- **Auth & Sessions** underpins all protected REST endpoints, Socket.io handshakes, and Demo Accounts.
- **Conversations** depends on User Search/Batch, Avatar Uploads (group avatars), and Realtime Connection.
- **Messages** depends on Conversations (membership, `lastMessage`, unread counts), Realtime Connection (live delivery & outbox), and Web Push (background notifications).
- **Settings** is a UI aggregator over Avatar Uploads, Web Push, Sessions, and Auth.

### Shared Code
- **Backend**:
  - Middleware (`backend/src/shared/middleware/`): `avatar.upload.ts`, `error.handler.ts`, `rate.limit.ts`, `request.logger.ts`, `security.ts`.
  - Config (`backend/src/config/`): `env.ts`, `env.schema.ts`, `auth-config.ts`.
  - Types (`backend/src/types/socket.ts`).
- **Frontend**:
  - HTTP/API (`frontend/src/lib/api/`): `endpoints.ts`, `http.client.ts`, `http.errors.ts`.
  - Utils (`frontend/src/lib/`): `avatar.utils.ts`, `date.ts`.
  - UI Primitives (`frontend/src/components/ui/`).
  - Types & Zod schemas (`frontend/src/types/`) and Zustand stores (`frontend/src/stores/`).

### Dependency Diagram

```mermaid
flowchart TD
  Auth["Auth & Sessions"]
  Demo["Demo Accounts & Cleanup"]
  Users["User Search & Batch"]
  Conv["Conversations & Groups"]
  Msg["Messages & Outbox"]
  Read["Read Receipts"]
  Typing["Typing & Presence"]
  RT["Realtime Connection"]
  Push["Web Push & PWA"]
  Avatar["Avatar Upload"]
  Settings["Settings & Theme"]

  Demo --> Auth
  Demo --> Conv
  Demo --> Msg
  Conv --> Users
  Conv --> Avatar
  Conv --> RT
  Msg --> Conv
  Msg --> RT
  Msg --> Push
  Read --> Msg
  Read --> Conv
  Read --> RT
  Typing --> RT
  Typing --> Conv
  RT --> Auth
  Push --> Auth
  Settings --> Avatar
  Settings --> Push
  Settings --> Auth
```

---

## 5) Database Schema

```mermaid
erDiagram
  USER {
    ObjectId _id PK
    string email UK
    string username UK
    string displayName
    string passwordHash
    string status
    string avatarUrl
    number maxSessions
    boolean isDemo
    boolean isDemoCompanion
    date demoExpiresAt
  }

  SESSION {
    ObjectId _id PK
    ObjectId userId FK
    string name
    string refreshTokenHash UK
    number currentVersion
    string activeAccessTokenId
    string device
    string ip
    string userAgent
    date lastActiveAt
    date expiresAt
  }

  CONVERSATION {
    ObjectId _id PK
    string type
    string directKey UK
    ObjectId createdBy FK
    ObjectId[] hiddenFor
    string name
    string avatarUrl
    date lastMessageAt
    object lastMessage
    array participants
  }

  MESSAGE {
    ObjectId _id PK
    ObjectId conversationId FK
    ObjectId senderId FK
    string type
    string content
    string clientId
    date expiresAt
  }

  PUSH_SUBSCRIPTION {
    ObjectId _id PK
    ObjectId userId FK
    string endpoint UK
    object keys
    string userAgent
  }

  DEMO_COUNTER {
    string _id PK
    number seq
  }

  USER ||--o{ SESSION : "owns"
  USER ||--o{ PUSH_SUBSCRIPTION : "registers"
  USER ||--o{ CONVERSATION : "creates_or_hides"
  USER ||--o{ MESSAGE : "sends"
  CONVERSATION ||--o{ MESSAGE : "contains"
```

---

## 6) Notes & Dead/Unusual Code

1. **Legacy `backend/swagger.ts`**: Unused file referencing an old `/api/v1` basePath and `./swagger-output.json`. `swagger-autogen`, `swagger-ui-express`, and `@types/swagger-ui-express` in `backend/package.json` are unused; the project uses `backend/scripts/generate-openapi.ts`, `backend/docs/openapi.yaml`, and `backend/docs.html` instead.
2. **Unused Frontend API Codegen**: `frontend/openapi-ts.config.ts` and `npm run sync:api` / `gen:api` target `frontend/src/lib/api/generated`, which does not exist; the frontend uses hand-written services in `frontend/src/lib/api/services/`.
3. **Avatars Stored as Data URLs in MongoDB**: User and group `avatarUrl` values are stored as Base64 data URLs directly inside MongoDB documents rather than on disk or object storage.
4. **In-Memory Presence vs DB `status` Field**: `User` has a `status` field (`online`/`offline`), but live presence is tracked in-memory via a `Map` in `backend/src/infrastructure/socket.presence.ts`, which is single-instance only without a Redis adapter.
5. **Duplicate Avatar Helper Wrapper**: `frontend/src/features/auth/avatar.utils.ts` wraps and re-exports utilities from `frontend/src/lib/avatar.utils.ts`.
