# Group 3: Messaging, Outbox & Drafts + Read Receipts & Unread Count

<div dir="rtl">
نظرة عامة: يغطي هذا الجزء نظام إرسال واستقبال الرسائل الفورية مع التصفح التدريجي للسجل ومنع التكرار عبر معرف العميل المولد، وآلية الصمود عند انقطاع الاتصال عبر صندوق الصادر لإعادة الإرسال والمسودات المؤقتة، بالإضافة إلى مؤشرات القراءة التراكمية وعداد الرسائل غير المقروءة وتحديث عنوان المتصفح تلقائياً.
</div>

---

## 1) Internal Details

### A) Backend Functions

#### 1. Message Service (`backend/src/modules/messages/message.service.ts`)
- `sendMessage(userId: string, conversationId: string, input: SendMessageInput)` (`L21-L93`):
  - Validates `userId` and `conversationId` as valid MongoDB ObjectIds (`kind: "invalid"` otherwise).
  - Calls `findConversationForUser(conversationId, userId)`; returns `{ kind: "forbidden" }` if not a participant.
  - **Idempotency check**: If `input.clientId` is present, queries `Message.findOne({ senderId, clientId })`. If found, returns `{ kind: "ok", message: existing, duplicate: true, participantUserIds }` without creating a duplicate.
  - Creates the `Message` document (`type: "user"`, `content`, `clientId: input.clientId ?? null`).
  - Atomically updates `Conversation` via `Conversation.updateOne`: sets `lastMessageAt`, `lastMessage` (`messageId`, `senderId`, `content.slice(0, 200)`), and pulls all participants from `hiddenFor` (`$pull: { hiddenFor: { $in: participantObjectIds } }`) so hidden chats reappear on new activity.
- `listMessages(userId: string, conversationId: string, query: ListMessagesQuery)` (`L95-L139`):
  - Validates IDs and checks `isParticipant(conversationId, userId)`.
  - Builds filter `{ conversationId }`, adding `_id: { $lt: query.cursor }` when `query.cursor` is provided.
  - Queries `Message.find(filter).sort({ _id: -1 }).limit(query.limit + 1).lean()`.
  - Uses the `+1` trick to compute `hasMore`, slices to `query.limit`, and sets `nextCursor` to the oldest returned item's `_id` (or `null`).
- `markMessageAsRead(userId: string, conversationId: string, messageId: string)` (`L141-L185`):
  - Validates all 3 ObjectIds, checks `isParticipant`, and verifies `Message.exists({ _id: messageId, conversationId })`.
  - Runs an atomic `Conversation.updateOne` using MongoDB's `$max` operator on `"participants.$.lastReadMessageId"` so the read pointer **never moves backward**.

#### 2. Message Notification Dispatcher (`backend/src/modules/messages/message.notifications.ts`)
- `notifyMessageCreated(params: NotifyMessageCreatedParams): void` (`L84-L109`):
  - If `params.io` is available, emits `"message:new"` to each participant's personal room (`user:${pId}`) — **not** the conversation room, avoiding duplicate delivery when a user is in both.
  - If `params.duplicate` is `true`, skips push notifications.
  - Otherwise fires `dispatchPushNotifications(...)` (`L39-L78`) non-blocking (`void ...catch()`), fetching sender's `displayName`/`username` and calling `sendPushToUser` for all recipients except the sender.

---

### B) Frontend Functions

#### 1. Outbox & Drafts Stores
- `useOutboxStore` (`frontend/src/stores/outbox.store.ts:L22-L42`):
  - In-memory queue of `OutboxEntry` (`{ clientId, conversationId, content, createdAt }`).
  - `enqueue` deduplicates by `clientId`; `remove` filters out `clientId`; `has` checks presence; `clearOutbox` resets on logout/auth failure.
- `useDraftStore` (`frontend/src/stores/drafts.store.ts:L16-L73`):
  - In-memory `draftsByConversationId: Record<string, string>` and `pendingSendCounts: Record<string, number>`.
  - `setDraft(conversationId, content)` deletes key when `content.length === 0`.
  - `incrementPendingSend` / `decrementPendingSend` track in-flight sends so empty direct chats stay visible in `ConversationsSidebar` while sending.

#### 2. Messages Cache (`frontend/src/features/chat/messages.cache.ts`)
- `createOptimisticMessage` (`L28-L47`): Builds a temporary `ChatMessage` with `_id: params.clientId` and `localStatus: "sending"`.
- `insertOptimisticMessage` (`L53-L99`): Prepends optimistic message to `pages[0].messages[0]` (newest-first), or resets an existing failed item with matching `clientId` back to `"sending"`.
- `reconcileOptimisticMessage` (`L105-L156`): Replaces the optimistic item (matching `_id` or `clientId`) with the confirmed server `Message` (`localStatus: "sent"`), or prepends if newly arrived.
- `markOptimisticMessageSending` (`L161-L189`) & `markOptimisticMessageFailed` (`L194-L223`): Updates `localStatus` and `errorMessage` for pending/failed items.
- `upsertMessageInCache` (`L228-L237`): Delegates to `reconcileOptimisticMessage`.
- `flattenMessagesPages` (`L243-L268`): Reverses newest-first pages and messages into oldest-first chronological order while deduplicating by `_id` via `seenIndexById`.
- `findHighestReadMessageIndex` (`L275-L293`): Finds the highest chronological index matching any other participant's `lastReadMessageId` using array position rather than lexical ObjectId comparison.

#### 3. Resilience & Outbox Flush (`frontend/src/lib/socket/resilience.ts`)
- `isTransientTransportError(error: ApiError): boolean` (`L63-L71`): Returns `false` for `SOCKET_ACK_ERROR` (validation/403), `true` for network errors, `null` status, `>= 500`, `408`, or `429`.
- `sendMessageWithResilience` (`L202-L251`):
  - Tries `attemptWebSocketSend` (`message:send` with `8_000ms` timeout) if `socketInstance.connected`.
  - On `ok` or `ack_error`, removes from `useOutboxStore` (and throws on `ack_error`).
  - On timeout or disconnected socket, falls back to REST `sendMessageRest` with the **exact same `clientId`**.
  - If REST throws a transient error, enqueues into `useOutboxStore`; otherwise removes from outbox.
- `markMessageReadWithResilience` (`L257-L281`): Tries `message:read` (`5_000ms` timeout) over Socket.io first, falling back to `markMessageReadRest` (`PATCH`).
- `flushOutbox(socketInstance, queryClient)` (`L287-L373`):
  - Uses `WeakSet<QueryClient>` (`activeOutboxFlushes`) to prevent concurrent flushes.
  - Iterates `useOutboxStore` snapshot FIFO, stops if unauthenticated or `!browserOnline`, marks item `"sending"`, calls `sendMessageWithResilience`, reconciles caches, and breaks loop on transient error.

#### 4. Hooks & UI Helpers
- `useMessagesInfiniteQuery` (`frontend/src/features/chat/use-messages.ts:L57-L107`): Fetches pages of `30` messages (`MESSAGE_LIMITS.listLimitDefault`), polls every `5_000ms` when `isRestFallbackActive`.
- `useSendMessageMutation` (`L109-L196`): Uses a `WeakMap<SendMessageVariables, string>` (`resolvedClientIds`) so `onMutate` and `mutationFn` share the exact same `crypto.randomUUID()` `clientId`.
- `useMarkMessageReadMutation` (`L198-L226`): Calls `markMessageReadWithResilience` and updates current user's `lastReadMessageId` in `QUERY_KEYS.conversations`.
- `useDocumentTitleUnread` (`frontend/src/features/chat/use-unread-title.ts:L8-L30`): Sums `unreadCount` across `useConversationsQuery` and sets `document.title` to `"(N) نجوى"` or `"نجوى"`.
- `parseMessageSegments` (`frontend/src/features/chat/chat.utils.ts:L12-L60`): Safely splits plain text into `"text"` and `"link"` segments without HTML parsing.

---

### C) Types, Generics & Shared Types

- **Backend**:
  - `SendMessageInput` & `ListMessagesQuery` (`message.schemas.ts:L21, L32`): Inferred via `z.infer`.
  - `CreatedMessageSummary` & `NotifyMessageCreatedParams` (`message.notifications.ts:L23-L37`).
- **Frontend**:
  - `ChatMessage extends Message` (`messages.types.ts:L22-L25`): Extends server `Message` with optional `localStatus?: "sending" | "sent" | "failed"` and `errorMessage?: string`.
  - `ChatMessagesInfiniteData = InfiniteData<ChatMessagesPage, string | undefined>` (`messages.cache.ts:L9-L12`): Typed React Query infinite cache structure where `pageParam` is `string | undefined` (cursor).
- **Shared Types & OpenAPI**:
  - No shared TS package; `frontend/src/types/messages/messages.schemas.ts` mirrors `backend/src/modules/messages/message.schemas.ts`.
  - `backend/scripts/generate-openapi.ts` documents REST endpoints in `backend/docs/openapi.yaml`; `gen:api` in FE is unused.

---

## 2) Actual Usage (Endpoints, Events & Wiring)

### REST Endpoints & Socket Events
- `GET /api/conversations/:conversationId/messages`:
  - FE: `useMessagesInfiniteQuery` (`use-messages.ts:L86`) -> `listMessages` (`messages.service.ts:L11`).
  - BE: `message.routes.ts:L28` (`requireAuth` inherited from `conversationRouter`) -> `listMessages()`.
- `POST /api/conversations/:conversationId/messages` (REST fallback) / `message:send` (Socket):
  - FE: `useSendMessageMutation` (`use-messages.ts:L121`) -> `sendMessageWithResilience` (`resilience.ts:L202`).
  - BE (Socket): `socket.events.ts:L131-L176` validates with `sendMessageSchema`, calls `sendMessage()`, acks `{ status: "ok", data: { message, duplicate } }`, calls `notifyMessageCreated()`.
  - BE (REST): `message.routes.ts:L55-L99` validates with `sendMessageSchema`, calls `sendMessage()`, calls `notifyMessageCreated()`, returns `201` (or `200` if `duplicate`).
- `PATCH /api/conversations/:conversationId/messages/:messageId/read` / `message:read` (Socket):
  - FE: `ChatPane.tsx` (`triggerMarkRead` -> `useMarkMessageReadMutation`) & `handlers.ts:L328` (auto-read when open & visible).
  - BE (Socket): `socket.events.ts:L179-L209` calls `markMessageAsRead()`, acks, and emits `"message:read_update"` to `conversation:${conversationId}`.
  - BE (REST): `message.routes.ts:L101-L135` calls `markMessageAsRead()`, emits `"message:read_update"` to `conversation:${conversationId}`, returns `{ status: "ok" }`.
- **Server -> Client Listeners (`frontend/src/lib/socket/handlers.ts`)**:
  - `message:new` (`L275-L334`): Upserts into `QUERY_KEYS.messages(conversationId)` if already cached, updates `QUERY_KEYS.conversations` (`lastMessage` + increments `unreadCount` if not own message and tab/conversation is not open & visible), and auto-marks as read if open & visible.
  - `message:read_update` (`L336-L346`): Calls `updateConversationParticipantReadInCache`.

---

## 3) Complete Flows & Real Examples

### A) Sending a Message (Optimistic UI -> Socket -> Timeout Fallback -> Outbox Flush)
1. User types `"مرحباً سارة"` in `MessageComposer.tsx` (`L81-L89`). `useDraftStore.setDraft("674c...", "مرحباً سارة")` saves the draft in memory.
2. User presses Enter (`L53-L58`). `submitMessage()` clears the draft (`L44`) and calls `onSend("مرحباً سارة")`.
3. `useSendMessageMutation` (`use-messages.ts:L128-L150`) generates `clientId = "uuid-1234"` via `resolveMessageClientId`, increments `pendingSendCounts`, inserts optimistic `ChatMessage` (`_id: "uuid-1234", localStatus: "sending"`) into `QUERY_KEYS.messages("674c...")`.
4. `sendMessageWithResilience` (`resilience.ts:L212`) emits `"message:send"` with `{ conversationId: "674c...", content: "مرحباً سارة", clientId: "uuid-1234" }`.
5. **If Socket succeeds**: `socket.events.ts:L131` saves `Message` (`_id: "674d..."`), updates `Conversation.lastMessage`, acks sender, and `notifyMessageCreated` emits `"message:new"` to `user:${pId}`. FE `onSuccess` reconciles `"uuid-1234"` -> `"674d..."` (`localStatus: "sent"`).
6. **If Socket times out (8s) and REST fails with network error**: `sendMessageWithResilience` (`L239-L245`) enqueues `{ clientId: "uuid-1234", ... }` into `useOutboxStore`; `onError` marks the bubble `"failed"` with a Retry button (`MessageItem.tsx:L94-L109`).
7. When Socket reconnects (`handlers.ts:L174`) or browser goes online, `flushOutbox` sends `"uuid-1234"` again. Backend detects `clientId` if it had actually succeeded earlier (`duplicate: true`) or creates it, and FE reconciles cleanly.

```mermaid
sequenceDiagram
  actor User
  participant MC as MessageComposer & ChatPane
  participant Mut as useSendMessageMutation
  participant Res as sendMessageWithResilience
  participant WS as Socket.io / REST (BE)
  participant DB as MongoDB

  User->>MC: Type & press Enter
  MC->>Mut: mutate("مرحباً سارة")
  Mut->>Mut: onMutate -> optimistic msg (localStatus: "sending")
  Mut->>Res: sendMessageWithResilience(clientId)
  alt Socket connected
    Res->>WS: emit "message:send" (8s timeout)
    WS->>DB: sendMessage() [dedupe by clientId]
    WS-->>Res: ack { status: "ok", message }
  else Timeout or disconnected
    Res->>WS: POST /api/conversations/:id/messages (same clientId)
    alt Network/5xx error
      Res->>Res: Enqueue in useOutboxStore -> mark "failed"
    else 201/200 OK
      WS-->>Res: { message }
    end
  end
  Res-->>Mut: { message, clientId }
  Mut->>Mut: Reconcile cache -> localStatus: "sent"
```

### B) Read Receipt & Unread Count Flow
1. Opening `ChatPane` (`ChatPane.tsx:L150-L168`) immediately resets `unreadCount: 0` on that conversation in `QUERY_KEYS.conversations` (updating `useDocumentTitleUnread`).
2. `triggerMarkRead` (`L281`) finds `latestIncomingConfirmed` and, if newer than `currentUserLastReadId`, calls `markReadMutation.mutate(msg._id)`.
3. `markMessageReadWithResilience` emits `"message:read"` (or `PATCH .../read`), backend runs `$max` on `participants.$.lastReadMessageId`, and broadcasts `"message:read_update"` to `conversation:${id}`.
4. Other participants receive `"message:read_update"` in `handlers.ts:L336`, updating `lastReadMessageId` in cache, which recalculates `highestReadIndex` (`messages.cache.ts:L275`) and turns `MessageStatusIcon` to double-check read state.

---

## 4) Messages-Specific Deep Dive

1. **Cursor Pagination**: Backend uses `_id < cursor` sorted by `_id: -1` with `limit + 1` (`message.service.ts:L120-L132`). Frontend (`useMessagesInfiniteQuery`) stores pages newest-first (`pages[0]` = newest), while `flattenMessagesPages` reverses pages and items to render oldest-first in `react-virtuoso` (`VIRTUOSO_START_INDEX = 100_000` minus `olderPagesCount`).
2. **Idempotency / Deduplication**:
   - Backend has a unique partial index `{ senderId: 1, clientId: 1 }` where `clientId` is a string (`message.model.ts:L49-L52`), plus an explicit `Message.findOne({ senderId, clientId })` check in `sendMessage` (`message.service.ts:L46-L59`).
   - Frontend generates one `clientId` per `SendMessageVariables` object via `WeakMap` (`use-messages.ts:L40-L55`) and reconciles by `_id` OR `clientId` (`messages.cache.ts:L14-L23`).
3. **Outbox & Retry**: `useOutboxStore` is **in-memory** (not persisted to `localStorage`), populated only on transient transport errors (`isTransientTransportError`). Flushed FIFO on Socket `connect` (`handlers.ts:L174`) or browser `online` recovery.
4. **Drafts Storage**: `useDraftStore` is **in-memory** (`draftsByConversationId`), cleared on submit (`MessageComposer.tsx:L44`) and on logout (`use-auth-mutations.ts:L91`).
5. **Read Receipts, Unread Count & Title**: Read pointers are monotonic (`$max`). Unread counts are tracked client-side per conversation in `QUERY_KEYS.conversations` (`handlers.ts:L304-L312`) and summed by `useDocumentTitleUnread` (`"(N) نجوى"`).

---

## 5) Unusual Patterns, Error Handling & Caveats

### Unusual Patterns
- **`WeakMap` for Stable `clientId` Across `onMutate` & `mutationFn`**: `resolvedClientIds` (`use-messages.ts:L40-L55`) guarantees that `onMutate` and `mutationFn` generate and share the exact same UUID without mutating the caller's `variables` object.
- **Personal Room Fan-Out for `message:new` vs Conversation Room for `message:read_update`**: `notifyMessageCreated` emits `"message:new"` to `user:${pId}` (so sidebar previews/unreads update even if the user hasn't joined `conversation:${id}`), whereas `"message:read_update"` is emitted to `conversation:${id}`.
- **Monotonic `$max` Read Pointer**: `Conversation.updateOne` uses `$max` on `ObjectId` (`message.service.ts:L180`) so out-of-order read requests never regress read status.

### Error Handling
- **Validation / Permission Errors (`4xx` / `SOCKET_ACK_ERROR`)**: Mapped to Arabic messages via `mapSocketAckErrorMessage` (`resilience.ts:L31-L57`), never queued in outbox, and mark the message `"failed"` in cache.
- **Transient Errors (Network / `5xx` / `408` / `429`)**: Enqueued in `useOutboxStore` for automatic FIFO retry; `flushOutbox` halts immediately on the first transient failure to preserve ordering.

### Potential Issues / Unclear Areas
1. **In-Memory Only Outbox & Drafts**: Both `useOutboxStore` and `useDraftStore` are in-memory Zustand stores without `persist` middleware, so refreshing the browser tab loses unsent outbox items and typed drafts.
2. **Duplicate Key Race on `clientId` in `sendMessage`**: `sendMessage` (`message.service.ts:L47-L68`) checks `Message.findOne` before `Message.create`. If two concurrent requests with the same `clientId` pass `findOne` simultaneously, `Message.create` will throw MongoDB `11000` (from the unique index) instead of returning `duplicate: true`.
3. **Read Pointer Index Fallback if Target Message Not Loaded**: `findHighestReadMessageIndex` (`messages.cache.ts:L275-L293`) searches `chronologicalMessages` for `lastReadMessageId`. If the other user's `lastReadMessageId` is an older message not in the currently loaded pages, `highestIndex` returns `-1` (showing unread for loaded messages, though in practice newer messages wouldn't be read before older ones).
