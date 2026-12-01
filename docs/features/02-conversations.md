# Group 2: Conversations Management + Group Participants & Admin Roles

<div dir="rtl">
نظرة عامة: يغطي هذا الجزء إدارة المحادثات الفردية والجماعية (عرض القائمة، إنشاء أو استعادة محادثة فردية، إنشاء مجموعة، تعديل الاسم والصورة، والإخفاء)، بالإضافة إلى إدارة أعضاء المجموعات والأدوار والصلاحيات (إضافة وإزالة أعضاء، تغيير الدور بين مشرف وعضو، ومغادرة المجموعة مع الترقية التلقائية لأقدم عضو عند خروج آخر مشرف).
</div>

---

## 1) Internal Details

### A) Backend Functions

#### 1. Access Helpers (`backend/src/modules/conversations/conversation.access.ts`)
- `findConversationForUser(conversationId: string, userId: string)` (`L32-L47`):
  - Validates both ObjectIds via `Types.ObjectId.isValid`; returns `null` if invalid.
  - Queries `Conversation.findOne({ _id, "participants.userId": userId })`.
- `isParticipant(conversationId: string, userId: string): Promise<boolean>` (`L56-L73`):
  - Validates ObjectIds and runs `Conversation.exists({ _id, "participants.userId": userId })`.
- `getParticipantIds(conversation: ConversationAccessLike | null | undefined): string[]` (`L81-L86`):
  - Maps `conversation.participants` to string IDs.
- `isAdmin(conversation: ConversationAccessLike | null | undefined, userId: string): boolean` (`L95-L104`):
  - Checks if `userId` exists in `participants` with `role === "admin"`.

#### 2. Internal Helpers (`backend/src/modules/conversations/conversation.service.ts`)
- `directConversationKey(firstId: string, secondId: string): string` (`L49-L54`):
  - Returns `[firstId, secondId].sort().join(":")` so the pair key is deterministic regardless of argument order.
- `populateAutomaticConversationNames(conversations: ConversationDocLike[], userId: string): Promise<void>` (`L74-L131`):
  - Collects counterpart user IDs for `direct` conversations missing a custom `name` or `avatarUrl`, batch-queries `User.find({ _id: { $in } }).select("_id displayName avatarUrl").lean()`, and mutates `conv.name` / `conv.avatarUrl` in place.
- `isDuplicateKeyError(error: unknown): boolean` (`L139-L146`):
  - Checks if `error.code === 11000`.
- `escapeRegex(value: string): string` (`L154-L156`):
  - Escapes regex metacharacters in user search queries.
- `countAdmins(participants: Array<{ role?: string }>): number` (`L161-L165`):
  - Counts participants where `role === "admin"`.

#### 3. Conversation & Membership Operations (`backend/src/modules/conversations/conversation.service.ts`)
- `getUsersByIds(userIds: string[])` (`L191-L219`):
  - Deduplicates IDs, validates ObjectIds, and returns `{ kind: "ok", users: PublicUserProfile[] }` or `{ kind: "invalid" }`.
- `searchUsers(currentUserId: string, input: UserSearchQuery): Promise<ConversationUserSearchResult[]>` (`L229-L268`):
  - Searches `username` / `email` with case-insensitive regex, excluding `currentUserId`, `isDemoCompanion: true`, and expired demo users. Sorted by `username: 1, _id: 1`, capped at `input.limit`.
- `createOrRestoreDirectConversation(userId: string, input: DirectConversationInput)` (`L281-L353`):
  - Validates ObjectIds, rejects self-chats (`currentObjectId.equals(otherObjectId)`), and verifies `otherUser` exists.
  - Looks up `{ directKey, type: "direct" }`. If absent, creates it (catching `11000` race condition and re-fetching).
  - If `userId` is in `hiddenFor`, removes it and saves (restoring the hidden conversation).
  - Populates counterpart's `displayName` and `avatarUrl` if unset.
- `createGroupConversation(userId: string, input: GroupConversationInput)` (`L362-L427`):
  - Validates IDs, deduplicates `participantIds` excluding creator, enforces `>= 1` other participant and `<= MAX_GROUP_PARTICIPANTS (100)`, verifies all exist in `User`.
  - Creates group with creator as `admin` and others as `member`.
- `listVisibleConversations(userId: string)` (`L437-L455`):
  - Queries `Conversation.find({ "participants.userId": userId, hiddenFor: { $ne: userId } })`, sorts descending by `lastMessageAt ?? createdAt` (tie-breaking by `_id`), and calls `populateAutomaticConversationNames`.
- `hideConversation(userId: string, conversationId: string)` (`L464-L475`):
  - Runs `Conversation.updateOne({ _id, "participants.userId": userId }, { $addToSet: { hiddenFor: userId } })`.
- `updateConversation(userId: string, conversationId: string, input: ConversationUpdateInput)` (`L486-L518`):
  - Fetches via `findConversationForUser`. For `group`, requires `isAdmin` and rejects `null`/empty `name`. Updates fields, saves, and re-populates automatic direct name if cleared to `null`.
- `updateGroupAvatar(userId: string, conversationId: string, avatarUrl: string | null)` (`L523-L552`):
  - Requires `group` type + `isAdmin`, updates `avatarUrl`, saves.
- `addGroupParticipants(userId: string, conversationId: string, input: AddParticipantsInput)` (`L562-L640`):
  - Requires `group` + `isAdmin`. Filters out already-present members idempotently, checks `MAX_GROUP_PARTICIPANTS (100)`, verifies users exist, pushes `{ userId, role: "member", joinedAt }`, strips them from `hiddenFor`, and saves.
- `removeGroupParticipant(userId: string, conversationId: string, targetUserId: string)` (`L646-L711`):
  - Requires `group` + `isAdmin`. Rejects if target is the last admin (`countAdmins <= 1`). Splices participant out, removes from `hiddenFor`, and saves.
- `leaveGroupConversation(userId: string, conversationId: string)` (`L718-L791`):
  - Removes caller from `participants` and `hiddenFor`.
  - If `participants.length === 0`, deletes the `Conversation` and all its `Message` docs in parallel.
  - If `countAdmins === 0` while members remain, finds the oldest member by `joinedAt` and promotes them to `admin`, returning `promotedUserId`.
- `updateGroupParticipantRole(userId: string, conversationId: string, targetUserId: string, input: UpdateParticipantRoleInput)` (`L797-L860`):
  - Requires `group` + `isAdmin`. Prevents demoting the last admin. Saves only if `role` actually changed.

---

### B) Frontend Functions

- **API Services**:
  - `frontend/src/lib/api/services/conversations/conversations.service.ts`: `listConversations`, `createConversation`, `createDirectConversation`, `updateConversation`, `uploadGroupAvatar`, `removeGroupAvatar`, `hideConversation`, `addGroupParticipants`, `removeGroupParticipant`, `updateGroupParticipantRole`, `leaveGroupConversation`.
  - `frontend/src/lib/api/services/users/users.service.ts`: `searchUsers`, `getUsersBatch`.
- **Cache Helpers (`frontend/src/features/conversations/conversations.cache.ts`)**:
  - Readers: `getParticipantIds` (`L15-L22`), `getOtherDirectParticipantId` (`L24-L35`), `isConversationAdmin` (`L37-L47`), `getOtherParticipantsLastReadIds` (`L49-L66`), `getCurrentUserLastReadId` (`L68-L79`).
  - Mutators: `sortConversationsByActivity` (`L84-L91`), `upsertConversationInCache` (`L96-L108`), `updateConversationLastMessageInCache` (`L114-L165`), `updateConversationParticipantReadInCache` (`L170-L207`), `removeParticipantFromConversationInCache` (`L212-L246`), `updateParticipantRoleInCache` (`L251-L286`), `removeConversationFromCache` (`L291-L299`).
- **React Query Hooks (`frontend/src/features/conversations/use-conversations.ts`)**:
  - Queries: `useConversationsQuery` (`L36-L59`, enables REST polling if `isRestFallbackActive`), `useUserSearchQuery` (`L61-L74`, `staleTime: 10_000`), `useUsersBatchQuery` (`L76-L98`, `staleTime: 60_000`, sorts & deduplicates IDs in query key).
  - Mutations: `useCreateConversationMutation`, `useCreateDirectConversationMutation`, `useUpdateConversationMutation`, `useHideConversationMutation`, `useAddGroupParticipantsMutation`, `useRemoveGroupParticipantMutation`, `useUpdateParticipantRoleMutation`, `useLeaveGroupConversationMutation`, `useUploadGroupAvatarMutation`, `useRemoveGroupAvatarMutation`.

---

### C) Types, Generics & Shared Types

- **Backend**:
  - `ConversationSchemaType = InferSchemaType<typeof conversationSchema> & { _id: Types.ObjectId }` (`conversation.model.ts:L133-L135`): Derives TS type directly from Mongoose schema.
  - `ParticipantLike`, `ConversationAccessLike` (`conversation.access.ts:L16-L23`), and `ConversationDocLike` (`conversation.service.ts:L59-L64`): Structural interfaces accepting both Mongoose documents and `.lean()` objects.
  - `createConversationSchema = z.union([groupConversationSchema, directConversationSchema])` (`conversation.schemas.ts:L42-L45`).
- **Frontend**:
  - `Pick<Conversation, "participants">` / `Pick<Conversation, "type" | "participants">` (`conversations.cache.ts:L16-L70`): Narrow structural parameter types for cache helpers and unit tests.
  - `ReadonlyArray<Conversation>` (`L85, L97, L115, L292`): Prevents accidental in-place mutation of React Query cache arrays.
  - `CreateConversationRequest = CreateDirectConversationRequest | CreateGroupConversationRequest` (`conversations.types.ts:L95-L97`).
- **Shared Types & OpenAPI**:
  - No shared TS package; `frontend/src/types/conversations/conversations.schemas.ts` mirrors `backend/src/modules/conversations/conversation.schemas.ts`.
  - `backend/scripts/generate-openapi.ts` generates `backend/docs/openapi.yaml`; frontend `gen:api` is unused.
  - Note: `Conversation.unreadCount?: number` (`conversations.types.ts:L68`) is a frontend-only local field not returned by the backend.

---

## 2) Actual Usage (Endpoints, Events & Wiring)

### REST Endpoints
- `GET /api/conversations` -> `useConversationsQuery` (`use-conversations.ts:L53`) -> `conversation.routes.ts:L126` (`listVisibleConversations`).
- `POST /api/conversations` -> `NewConversationDialog.tsx:L171` / `handleCreateGroup` -> `conversation.routes.ts:L134`. Group creation emits `conversation:created` to all `user:${pId}` rooms (`L151-L157`).
- `POST /api/conversations/:conversationId/hide` -> `ConversationsSidebar.tsx:L99` -> `conversation.routes.ts:L183` -> `204`. FE removes conversation & its message query from cache.
- `PATCH /api/conversations/:conversationId` -> `EditConversationDialog.tsx:L59` / `GroupDetailsDialog.tsx:L181` -> `conversation.routes.ts:L200`. Emits `conversation:updated` to all `user:${pId}` (re-populating counterpart name if direct chat name was reset to `null`).
- `PUT` / `DELETE /api/conversations/:conversationId/avatar` -> `GroupDetailsDialog.tsx` / `NewConversationDialog.tsx` -> `conversation.routes.ts:L280, L301`. Emits `conversation:updated`.
- `POST /api/conversations/:conversationId/participants` -> `GroupDetailsDialog.tsx` -> `conversation.routes.ts:L317`. Joins added users' sockets to `conversation:${id}`, emits `conversation:created` to added users, and `participant:added` to all participants.
- `DELETE /api/conversations/:conversationId/participants/:userId` -> `GroupDetailsDialog.tsx` -> `conversation.routes.ts:L359`. Leaves `conversation:${id}` for removed user's sockets, emits `participant:removed` to all + removed user.
- `POST /api/conversations/:conversationId/leave` -> `GroupDetailsDialog.tsx` -> `conversation.routes.ts:L397`. Leaves `conversation:${id}`, emits `participant:removed` (with `deleted` & `promotedAdminId`) and, if promoted, `participant:role_changed`.
- `PATCH /api/conversations/:conversationId/participants/:userId/role` -> `GroupDetailsDialog.tsx` -> `conversation.routes.ts:L440`. Emits `participant:role_changed` if changed.
- `GET /api/users/search` & `POST /api/users/batch` -> `NewConversationDialog.tsx:L124`, `GroupDetailsDialog.tsx:L135-L140` -> `conversation.routes.ts:L92, L105`.

### WebSocket Listeners (`frontend/src/lib/socket/handlers.ts`)
- `conversation:created` (`L365-L372`): Calls `upsertConversationInCache`.
- `conversation:updated` (`L374-L381`): Calls `upsertConversationInCache`.
- `participant:added` (`L383-L388`): Calls `upsertConversationInCache`.
- `participant:removed` (`L390-L425`): If `payload.userId === currentUserId`, removes conversation + messages from cache and sets `joinError` if active; otherwise calls `removeParticipantFromConversationInCache`.
- `participant:role_changed` (`L427-L439`): Calls `updateParticipantRoleInCache`.

---

## 3) Complete Flows & Real Examples

### A) Creating / Restoring a Direct Conversation
1. User clicks new chat button in `ConversationsSidebar.tsx:L145`.
2. Types `"sara"` in `NewConversationDialog.tsx` -> 250ms debounce (`L86-L94`) -> `GET /api/users/search?q=sara` (`L124`).
3. User clicks Sara (`id: "674a..."`) -> `handleSelectUser` (`L157`) -> `POST /api/conversations` with `{ participantId: "674a..." }` (`L171`).
4. Backend `conversation.routes.ts:L162` calls `createOrRestoreDirectConversation` (`conversation.service.ts:L281`):
   - Computes `directKey = "674a...:674b..."`.
   - Finds existing conversation that was hidden by caller, removes caller from `hiddenFor` and saves (`L335-L340`).
   - Populates Sara's `displayName` and `avatarUrl` if unset (`L343-L350`).
5. Returns `200 { conversation }` (`created: false`).
6. FE `useCreateDirectConversationMutation` (`use-conversations.ts:L124`) upserts into `QUERY_KEYS.conversations`, closes dialog, and navigates to `/conversations/674c...` (`NewConversationDialog.tsx:L174-L175`).

```mermaid
sequenceDiagram
  actor User
  participant NCD as NewConversationDialog (FE)
  participant Route as POST /api/conversations (BE)
  participant Svc as conversation.service (BE)
  participant DB as MongoDB

  User->>NCD: Select user from search results
  NCD->>Route: POST /api/conversations { participantId }
  Route->>Svc: createOrRestoreDirectConversation(userId, input)
  Svc->>DB: User.findById + Conversation.findOne({ directKey })
  alt Exists & hiddenFor includes userId
    Svc->>DB: Remove userId from hiddenFor & save
  else Does not exist
    Svc->>DB: Conversation.create({ directKey, participants })
  end
  Svc-->>Route: { kind: "ok", conversation, created }
  Route-->>NCD: 200 or 201 { conversation }
  NCD-->>User: Upsert cache & navigate to chat
```

### B) Group Creation & Last Admin Leaving
1. User switches to group mode in `NewConversationDialog.tsx`, enters `name: "فريق التصميم"` and selects `["u2", "u3"]` -> `POST /api/conversations`.
2. `createGroupConversation` (`conversation.service.ts:L362`) creates group with creator as `admin` and `["u2", "u3"]` as `member`. Route emits `conversation:created` to all 3 `user:${pId}` rooms (`conversation.routes.ts:L151-L157`).
3. Later, the admin clicks Leave Group in `GroupDetailsDialog.tsx` -> `POST /api/conversations/:id/leave`.
4. `leaveGroupConversation` (`conversation.service.ts:L718`) removes the admin, sees `countAdmins === 0` with remaining members, finds oldest member by `joinedAt`, and promotes them to `admin` (`L766-L780`).
5. Route calls `socketsLeave` for leaver, emits `participant:removed` (with `promotedAdminId`) to all + leaver, and emits `participant:role_changed` to remaining members (`conversation.routes.ts:L406-L428`).

```mermaid
sequenceDiagram
  actor Admin as Leaving Admin
  participant GDD as GroupDetailsDialog (FE)
  participant Route as POST /leave (BE)
  participant Svc as conversation.service (BE)
  participant IO as Socket.io (BE)
  participant Members as Remaining Members (FE)

  Admin->>GDD: Click Leave Group
  GDD->>Route: POST /api/conversations/:id/leave
  Route->>Svc: leaveGroupConversation(userId, convId)
  Svc->>Svc: Remove admin + promote oldest member to admin
  Svc-->>Route: { remainingUserIds, promotedUserId }
  Route->>IO: socketsLeave + emit participant:removed + emit participant:role_changed
  IO-->>Members: Update participants & roles in cache
  Route-->>GDD: 200 OK -> remove conversation from leaver's cache
```

---

## 4) Conversations-Specific Deep Dive

1. **Why "Restore" for Direct Conversations?**
   - `Conversation` enforces a unique partial index on `directKey` (`conversation.model.ts:L122-L129`) so only one direct conversation can ever exist between any pair of users.
   - Hiding a chat (`hideConversation`) adds `userId` to `hiddenFor` via `$addToSet` without deleting the conversation or its messages for the other user.
   - Starting a chat again with the same person finds the existing document and removes `userId` from `hiddenFor`, restoring the old thread.
   - **Frontend Sidebar Filter**: In `ConversationsSidebar.tsx:L67-L77`, empty direct conversations (no `lastMessage`/`lastMessageAt`, no draft, no outbox item) are hidden from the sidebar, whereas groups are always shown.
2. **Group Creation**: Max `100` participants (`MAX_GROUP_PARTICIPANTS`), requires non-empty `name`, `>= 2` participants on creation, and `>= 1` `admin` (`conversation.model.ts:L98-L119`).
3. **Roles & Permission Checks**:
   - Roles are `"admin" | "member"` (direct chats must have all `"member"`).
   - Every service method starts with `findConversationForUser` (membership check), then `isAdmin` for group metadata, avatar, adding/removing members, and changing roles.
   - Removing or demoting the last admin is blocked (`countAdmins <= 1`). Only `leaveGroupConversation` can remove the last admin by auto-promoting the oldest member (or deleting the group + its messages if empty).
4. **Model Relationships**: `Conversation` references `User` via `participants.userId`, `createdBy`, and `hiddenFor`, and references `Message` via `participants.lastReadMessageId` and `lastMessage.messageId`.

---

## 5) Unusual Patterns, Error Handling & Caveats

### Unusual Patterns
- **Partial Unique Index**: `partialFilterExpression: { directKey: { $type: "string" } }` (`conversation.model.ts:L126`) allows multiple `group` docs without `directKey` while enforcing uniqueness on `direct` chats.
- **Race-Condition Recovery**: `createOrRestoreDirectConversation` catches `11000` duplicate key errors and re-fetches the concurrently created chat (`conversation.service.ts:L325-L328`).
- **HTTP-Driven Socket Room Sync**: Group membership routes directly call `io.in(...).socketsJoin` / `socketsLeave` (`conversation.routes.ts:L337, L374, L407`).

### Error Handling
- **Backend**: `sendServiceError` (`conversation.routes.ts:L62-L72`) maps `{ kind: "invalid" | "forbidden" | "not_found" }` to `400` / `403` / `404`. `emitWithSocket` (`L74-L83`) swallows uninitialized socket server errors for HTTP-only tests.
- **Frontend**: All mutations in `use-conversations.ts` surface errors via `toast.error(toApiError(error).message)` in `onError`.

### Potential Issues / Unclear Areas
1. **No `conversation:created` Socket Event for Direct Chats**: `conversation.routes.ts:L145-L177` emits `conversation:created` for groups, but not for direct conversations; the counterpart only sees the chat once a message is sent or conversations are refetched.
2. **Hiding Does Not Leave Socket Room**: `POST /:conversationId/hide` (`conversation.routes.ts:L183-L194`) does not call `socketsLeave`, so the user's socket remains in `conversation:${id}` until disconnect/leave.
3. **`unreadCount` Is Client-Only**: `Conversation.unreadCount` (`conversations.types.ts:L68`) is never returned by the backend; it is incremented/reset locally in the frontend cache during the active session.
