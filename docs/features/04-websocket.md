# Group 4: Realtime Connection & Resilience + Typing Indicators & Presence

<div dir="rtl">
نظرة عامة: يغطي هذا الجزء البنية التحتية للاتصال اللحظي عبر مقابس الويب (المصافحة والمصادقة، الغرف الشخصية وغرف المحادثات، قائمة جميع الأحداث المتبادلة، إعادة الاتصال التلقائي وتجديد التوكن، والتبديل التلقائي لاستطلاع الشبكة عند الانقطاع)، بالإضافة إلى مؤشرات الكتابة وتبعية حالة الحضور (متصل / غير متصل) لمشاركي المحادثات الفردية.
</div>

---

## 1) Internal Details

### A) Backend Functions

#### 1. Socket.io Server Lifecycle (`backend/src/infrastructure/socket.ts`)
- `initSocketServer(httpServer: http.Server, logger: Logger): AppSocketServer` (`L35-L76`):
  - Instantiates `SocketIOServer<ClientToServerEvents, ServerToClientEvents, InterServerEvents, SocketData>` with CORS (`env.frontendUrl`, `credentials: true`) and `transports: ["websocket", "polling"]`.
  - Attaches `socketAuthMiddleware`.
  - On `"connection"`: joins the personal room `user:${userId}` (`L57`), calls `registerSocketEvents(io, socket, logger)`, and logs connect/disconnect.
- `getSocketServer(): AppSocketServer` (`L81-L86`): Returns active `io` instance or throws if uninitialized.
- `closeSocketServer(): Promise<void>` (`L91-L101`): Gracefully closes Socket.io server during shutdown.

#### 2. Socket Authentication Middleware (`backend/src/infrastructure/socket.auth.ts`)
- `extractToken(socket: AppSocket): string | null` (`L36-L58`):
  - Checks `socket.handshake.headers.authorization` first, then `socket.handshake.auth?.authorization`, then `socket.handshake.auth?.token`, stripping optional `Bearer ` prefix.
- `socketAuthMiddleware(socket: AppSocket, next)` (`L63-L108`):
  - Extracts token (`"Unauthorized: Missing authorization header"` if missing).
  - Verifies JWT via `jwtVerify` (`"Unauthorized: Invalid or expired token"` on failure).
  - Validates `sub`, `sid`, `tokenId` (`"Unauthorized: Invalid token payload"`).
  - Checks MongoDB `Session` via `isAccessTokenValid(sid, sub, tokenId)` (`"Unauthorized: Session is invalid or revoked"`).
  - Attaches `socket.data.user = { id: payload.sub, sid: payload.sid }` and calls `next()`.

#### 3. In-Memory Presence Store (`backend/src/infrastructure/socket.presence.ts`)
- Uses `activeUserSockets = new Map<string, Set<string>>()` (`L9`) to support multiple tabs/devices per user on a single server instance:
  - `addUserSocket(userId, socketId): boolean` (`L15-L24`): Returns `true` only on `offline -> online` transition (first socket).
  - `removeUserSocket(userId, socketId): boolean` (`L30-L40`): Returns `true` only on `online -> offline` transition (last socket closed).
  - `isUserConnected(userId): boolean` (`L46-L48`): Checks `size > 0`.

#### 4. Socket Event Handlers (`backend/src/infrastructure/socket.events.ts`)
- `broadcastPresence(io, userId, status, logger)` (`L50-L81`):
  - Queries `Conversation.find({ type: "direct", "participants.userId": userId }, "participants.userId").lean()`, collects unique counterpart IDs, and emits `"user:status"` to each `user:${recipientId}` room.
- `registerSocketEvents(io, socket, logger)` (`L86-L240`):
  - Calls `addUserSocket`; if `true`, broadcasts `"online"`.
  - Registers listeners for `"join:conversation"`, `"leave:conversation"`, `"message:send"`, `"message:read"`, `"typing:start"`, `"typing:stop"`, and `"disconnect"` (which calls `removeUserSocket` and broadcasts `"offline"` if `true`).

---

### B) Frontend Functions

#### 1. Socket Singleton (`frontend/src/lib/socket/client.ts`)
- `socket: AppSocket` (`L23-L25`): Created outside React with `autoConnect: false`, `path: "/socket.io"`, `transports: ["websocket", "polling"]`, `tryAllTransports: true`, and dynamic `auth: (cb) => cb({ token: getAccessToken() })` so every reconnect reads the latest in-memory access token.

#### 2. Stores
- `useConnectionStore` (`frontend/src/stores/connection.store.ts:L33-L125`):
  - Tracks `status` (`"disconnected" | "connecting" | "reconnecting" | "connected"`), `transport` (`"websocket" | "polling" | null`), `activeConversationId`, `disconnectedSince`, `isRestFallbackActive`, `browserOnline`, `lastError`, and `joinError`.
- `usePresenceStore` (`frontend/src/stores/presence.store.ts:L16-L41`):
  - Tracks `statusByUserId: Record<string, "online" | "offline">`. Unknown users default to `"unknown"` via `getUserPresence()`. Cleared on every socket reconnect.
- `useTypingStore` (`frontend/src/stores/typing.store.ts:L25-L113`):
  - Tracks `typingByConversation: Record<string, string[]>` with per-`(conversationId, userId)` `window.setTimeout` auto-expiry after `5_000ms` (`TYPING_RECEIVER_AUTO_EXPIRE_MS`).
  - `useTypingUserIds(conversationId)` (`L106-L113`) returns a module-level `EMPTY_TYPING_USERS` constant when empty to prevent React infinite re-renders.

#### 3. Realtime Handlers (`frontend/src/lib/socket/handlers.ts`)
- `emitJoinConversation` (`L74-L99`) & `emitLeaveConversation` (`L101-L110`): Emit room join/leave with `joinError` state tracking.
- `registerRealtimeHandlers(socketInstance, queryClient)` (`L116-L472`):
  - Attaches all listeners and returns a StrictMode-safe cleanup function (`isDisposed = true`, detaches engine `"upgrade"`, removes all `.on` listeners).
  - Handles `"connect"`, `"disconnect"`, `"connect_error"` (including single-shot token refresh recovery), `"reconnect_attempt"`, and all 9 domain events.

#### 4. Provider, Room Hook & Typing Hooks
- `RealtimeProvider` (`frontend/src/features/connection/RealtimeProvider.tsx:L24-L154`):
  - Registers global handlers once per mount.
  - Connects/disconnects `socketInstance` strictly based on `authStatus === "authenticated" && hasAccessToken`.
  - Listens to `window` `"online"` / `"offline"` events to reconnect and flush outbox.
  - Activates `isRestFallbackActive` immediately when offline, or after `REST_FALLBACK_DELAY_MS` (`5_000ms`) of sustained disconnection.
- `useConversationRoom(conversationId)` (`frontend/src/features/connection/use-conversation-room.ts:L20-L51`):
  - Sets `activeConversationId`, emits `join:conversation` on mount, emits `leave:conversation` on unmount, and redirects to `/` with toast if `joinError` occurs.
- `useTypingSender(conversationId)` (`frontend/src/features/chat/use-typing-sender.ts:L7-L82`):
  - Emits `"typing:start"` on first keystroke, resets a `2_000ms` (`TYPING_SENDER_IDLE_DELAY_MS`) idle timer to emit `"typing:stop"`, and emits `"typing:stop"` on blur, send, or unmount/conversation change.
- `TypingIndicator` (`frontend/src/features/chat/components/TypingIndicator.tsx:L9-L58`):
  - Renders animated typing dots when `!isRestFallbackActive` and other users are typing.

---

### C) Types, Generics & Shared Types

- **Backend (`backend/src/types/socket.ts`)**:
  - `SocketAckResponse<T = unknown>` (`L18-L22`): Generic ack envelope `{ status: "ok" | "error"; data?: T; error?: string }`.
  - `ServerToClientEvents` (`L25-L66`), `ClientToServerEvents` (`L69-L88`), `InterServerEvents` (`L91`), `SocketData` (`L14-L16`).
- **Frontend (`frontend/src/types/socket/socket.types.ts` & `frontend/src/lib/socket/events.ts`)**:
  - `AppSocket = Socket<ServerToClientEvents, ClientToServerEvents>` (`socket.types.ts:L95`).
  - `RealtimeSocket` (`events.ts:L82-L191`): Minimal typed interface shared between the real Socket.io client and test `FakeSocket` implementations (`frontend/src/test/fake-socket.ts`).
- **Shared Types**: Defined separately on backend and frontend (`backend/src/types/socket.ts` vs `frontend/src/types/socket/socket.types.ts`).

---

## 2) Complete Socket.io Event Catalog & Rooms

### Rooms
1. **Personal Room (`user:${userId}`)**: Joined automatically on authenticated connection (`socket.ts:L57`). Used for `message:new`, `user:status`, `conversation:created`, `conversation:updated`, `participant:added`, `participant:removed`, `participant:role_changed`.
2. **Conversation Room (`conversation:${conversationId}`)**: Joined via `join:conversation` (requires `isParticipant`) or `socketsJoin` on group add. Used for `message:read_update` and `user:typing` (`socket.to(room).emit(...)`).

### Client -> Server Events
| Event | Payload | Ack Response | Backend Handler (`socket.events.ts`) |
| :--- | :--- | :--- | :--- |
| `join:conversation` | `conversationId: string` | `SocketAck<{ conversationId: string }>` | `L100-L123`: Validates ObjectId + `isParticipant`, calls `socket.join("conversation:" + id)`. |
| `leave:conversation` | `conversationId: string` | — | `L126-L128`: Calls `socket.leave("conversation:" + id)`. |
| `message:send` | `{ conversationId, content, clientId? }` | `SocketAck<{ message, duplicate }>` | `L131-L176`: Validates `sendMessageSchema`, calls `sendMessage()`, acks, calls `notifyMessageCreated()`. |
| `message:read` | `{ conversationId, messageId }` | `SocketAck<{ status: "ok" }>` | `L179-L209`: Calls `markMessageAsRead()`, acks, emits `message:read_update` to conversation room. |
| `typing:start` | `conversationId: string` | — | `L212-L221`: Requires `socket.rooms.has(room)`, broadcasts `user:typing` (`isTyping: true`) via `socket.to(room)`. |
| `typing:stop` | `conversationId: string` | — | `L223-L232`: Requires `socket.rooms.has(room)`, broadcasts `user:typing` (`isTyping: false`) via `socket.to(room)`. |

### Server -> Client Events
| Event | Payload | Emitted From (BE) | Frontend Handler (`handlers.ts`) |
| :--- | :--- | :--- | :--- |
| `message:new` | `{ conversationId, message }` | `message.notifications.ts:L88` (`user:${pId}`) | `L275-L334`: Upserts message cache, updates conversation preview/unread, auto-marks read. |
| `message:read_update` | `{ conversationId, userId, lastReadMessageId }` | `socket.events.ts:L194` & `message.routes.ts:L122` | `L336-L346`: Calls `updateConversationParticipantReadInCache`. |
| `user:typing` | `{ conversationId, userId, isTyping }` | `socket.events.ts:L216, L227` (`socket.to(room)`) | `L348-L356`: Calls `useTypingStore.setTyping(...)`. |
| `user:status` | `{ userId, status: "online" \| "offline" }` | `socket.events.ts:L73` (`user:${recipientId}`) | `L358-L363`: Calls `usePresenceStore.setUserStatus(...)`. |
| `conversation:created` | `{ conversation }` | `conversation.routes.ts:L153, L338` | `L365-L372`: Calls `upsertConversationInCache`. |
| `conversation:updated` | `{ conversationId, conversation }` | `conversation.routes.ts:L235, L240, L267` | `L374-L381`: Calls `upsertConversationInCache`. |
| `participant:added` | `{ conversationId, userIds, conversation }` | `conversation.routes.ts:L344` | `L383-L388`: Calls `upsertConversationInCache`. |
| `participant:removed` | `{ conversationId, userId, deleted?, promotedAdminId? }` | `conversation.routes.ts:L383, L411` | `L390-L425`: Removes chat if caller was removed, else updates participants. |
| `participant:role_changed` | `{ conversationId, userId, role }` | `conversation.routes.ts:L421, L463` | `L427-L439`: Calls `updateParticipantRoleInCache`. |

---

## 3) Complete Flows & Real Examples

### A) Handshake, Token Expiry Recovery & Reconnect Flow
1. After login sets `accessToken` in `useAuthStore`, `RealtimeProvider` (`RealtimeProvider.tsx:L50-L56`) calls `socketInstance.connect()`.
2. `client.ts:L12-L14` invokes `auth: (cb) => cb({ token: getAccessToken() })`.
3. If the access token expired while disconnected, `socketAuthMiddleware` (`socket.auth.ts:L80`) rejects with `"Unauthorized: Invalid or expired token"`.
4. `handlers.ts:L204-L243` catches `connect_error`, ensures `!refreshRetryUsed`, calls `refreshSession()`, and on getting a new token calls `socketInstance.connect()` again (`L229`).
5. On `"connect"` (`L148-L176`): sets `status = "connected"`, attaches engine `"upgrade"` listener, re-emits `join:conversation` for `activeConversationId`, invalidates `conversations` and active `messages` queries, flushes `useOutboxStore`, and clears `usePresenceStore`.

```mermaid
sequenceDiagram
  participant RP as RealtimeProvider & handlers.ts (FE)
  participant Socket as Socket.io Server (BE)
  participant Auth as socketAuthMiddleware (BE)
  participant Refresh as POST /api/auth/refresh (BE)

  RP->>Socket: connect() with expired accessToken
  Socket->>Auth: socketAuthMiddleware(socket)
  Auth-->>RP: connect_error("Unauthorized: Invalid or expired token")
  RP->>Refresh: refreshSession()
  Refresh-->>RP: New accessToken
  RP->>Socket: connect() with new accessToken
  Socket->>Auth: Valid token + active MongoDB session
  Auth-->>Socket: next() -> join user:${userId}
  Socket-->>RP: "connect" event
  RP->>Socket: emit "join:conversation" (activeConversationId)
  RP->>RP: invalidateQueries + flushOutbox + clearPresence
```

### B) Typing Indicators & Presence Flow
1. **Typing**: User types in `MessageComposer.tsx` -> `useTypingSender.handleKeystroke()` (`use-typing-sender.ts:L48`) emits `"typing:start"` once and starts a `2_000ms` timer. Backend `socket.events.ts:L212` checks `socket.rooms.has(room)` and broadcasts `"user:typing"` (`isTyping: true`). Receiver's `useTypingStore.setTyping` (`typing.store.ts:L28`) adds `userId` and sets a `5_000ms` auto-expire safety timer. After `2_000ms` of idle (or blur/send), sender emits `"typing:stop"`.
2. **Presence**: When User A connects their first socket (`addUserSocket` returns `true`), `broadcastPresence` (`socket.events.ts:L50`) finds all `direct` conversations involving User A and emits `"user:status"` (`status: "online"`) to each counterpart's `user:${recipientId}` room. When User A's last socket closes (`removeUserSocket` returns `true`), it emits `"offline"`.

---

## 4) WebSocket-Specific Deep Dive

1. **Handshake & Auth**: Supports `Authorization` header (for Node/CLI clients) and `handshake.auth.token` (used by browser `socket.io-client`). Validates both JWT signature and live MongoDB `Session.activeAccessTokenId`.
2. **Reconnect & REST Fallback**: If disconnected for `> 5_000ms` (`REST_FALLBACK_DELAY_MS`) or when `navigator.onLine === false`, `RealtimeProvider` (`L108-L147`) sets `isRestFallbackActive = true`, which triggers `5_000ms` polling on `useMessagesInfiniteQuery` and `20_000ms` polling on `useConversationsQuery`, hides typing/online indicators, and shows `ConnectivityBanner`.
3. **Server-Side Room Guard on Typing**: Typing events silently ignore requests if the socket has not joined `conversation:${conversationId}` (`if (!socket.rooms.has(room)) return;` at `socket.events.ts:L215, L226`).

---

## 5) Unusual Patterns, Error Handling & Caveats

### Unusual Patterns
- **React StrictMode-Safe Handler Registration**: `registerRealtimeHandlers` (`handlers.ts:L116`) uses an `isDisposed` flag and explicitly removes every listener and engine `"upgrade"` hook in its returned cleanup callback.
- **Zero-Allocation Empty Selector**: `useTypingUserIds` (`typing.store.ts:L23, L106-L113`) returns a module-level `EMPTY_TYPING_USERS` array so Zustand selectors don't trigger infinite re-renders.
- **No Initial Presence Snapshot**: `usePresenceStore` starts empty and is cleared on every reconnect (`handlers.ts:L175`); users without a live `"user:status"` event are treated as `"unknown"` rather than `"offline"`.

### Error Handling
- **`connect_error` Auth Matrix (`handlers.ts:L201-L269`)**:
  - `"Unauthorized: Invalid or expired token"`: Attempts one `refreshSession()`; if `refreshRetryUsed` is already `true` or refresh fails, runs `performCentralSocketLogout`.
  - `"Unauthorized: Session is invalid or revoked"`, `"Missing authorization header"`, `"Invalid token payload"`: Immediately runs `performCentralSocketLogout` with Arabic error toast.
  - Other errors: Sets `connectionStore.setConnectionError(message, socketInstance.active)`.
- **`join:conversation` Denial**: Sets `joinError` in `useConnectionStore`; `useConversationRoom` (`L42-L50`) shows an Arabic toast and navigates back to `/`.

### Potential Issues / Unclear Areas
1. **Single-Instance Presence Only**: `activeUserSockets` (`socket.presence.ts:L9`) is an in-memory `Map` and `InterServerEvents` (`backend/src/types/socket.ts:L91`) is empty (`Record<string, never>`). Multi-instance scaling would require a Redis adapter and shared presence store.
2. **No Initial Online List on Connect**: When User B logs in *after* User A is already online, User B does not receive an initial snapshot of currently online direct counterparts until User A reconnects or sends a status change (though `User.status` exists in the DB schema, it is not updated by `socket.presence.ts`).
3. **Unused `ping` / `pong` Types**: `backend/src/types/socket.ts:L65, L87` declares `ping` and `pong` events, which have no handlers in `socket.events.ts` or `frontend/src/types/socket/socket.types.ts`.
