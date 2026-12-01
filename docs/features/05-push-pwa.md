# Group 5: Web Push Notifications & PWA

<div dir="rtl">
نظرة عامة: يغطي هذا الجزء نظام إشعارات الدفع الفورية عبر المتصفح باستخدام مفاتيح التشفير القياسية، حيث يتم إرسال الإشعارات في الخلفية عند وصول رسائل جديدة دون تأخير الاستجابة، بالإضافة إلى تطبيق الويب التقدمي وعامل الخدمة المسؤول عن التخزين المؤقت وعرض الإشعارات عند عدم ظهور التطبيق وفتح المحادثة مباشرة عند النقر.
</div>

---

## 1) Internal Details

### A) Backend Functions

#### 1. Push Service (`backend/src/modules/push/push.service.ts`)
- `isPushConfigured(): boolean` (`L36-L40`):
  - Returns `true` when `env.vapidPublicKey`, `env.vapidPrivateKey`, and `env.vapidSubject` are all truthy.
- `ensureVapidConfigured(): boolean` (`L42-L53`):
  - Lazily calls `web-push`'s `setVapidDetails(vapidSubject, vapidPublicKey, vapidPrivateKey)` once.
- `truncatePushBody(content: string, maxLength = 100): string` (`L58-L62`):
  - Trims content and truncates to `100` chars with `"..."` if longer.
- `upsertPushSubscription(params: UpsertPushSubscriptionParams): Promise<SavedPushSubscription>` (`L76-L101`):
  - Uses `PushSubscription.findOneAndUpdate({ endpoint }, { $set: { userId, keys, userAgent } }, { upsert: true, returnDocument: "after", setDefaultsOnInsert: true })`. Reassigns ownership if the browser endpoint previously belonged to another user on the same device.
- `deletePushSubscription(userId: string, endpoint: string): Promise<boolean>` (`L106-L116`):
  - Deletes matching `{ userId, endpoint }` from `PushSubscription`.
- `sendPushToUser(userId: string, payload: PushMessagePayload, logger?: PushLogger): Promise<void>` (`L122-L171`):
  - Queries all `PushSubscription` docs for `userId`.
  - Calls `web-push` `sendNotification` in parallel via `Promise.allSettled`.
  - Collects endpoints returning HTTP `404` or `410` (expired/unsubscribed) into `staleEndpoints` and batch-deletes them (`PushSubscription.deleteMany`).

#### 2. Message Push Fan-Out (`backend/src/modules/messages/message.notifications.ts`)
- `dispatchPushNotifications` (`L39-L78`):
  - Skips if `!isPushConfigured()` or no non-sender recipients.
  - Fetches sender's `displayName`/`username`, builds `{ senderName, body, conversationId, messageId, sentAt, tag: conversationId }`, and calls `sendPushToUser` for each recipient.
- `notifyMessageCreated` (`L84-L109`):
  - Fires `dispatchPushNotifications` asynchronously (`void ...catch()`) only when `params.duplicate === false`.

---

### B) Frontend & Service Worker Functions

#### 1. Push API Service (`frontend/src/lib/api/services/push/push.service.ts`)
- `getVapidPublicKey()` (`L16-L21`), `savePushSubscription(payload)` (`L23-L27`), `deletePushSubscription(endpoint, options?)` (`L29-L37`).

#### 2. Push Utilities (`frontend/src/features/notifications/push.utils.ts`)
- `isPushApiSupported()` (`L5-L13`): Checks `"serviceWorker" in navigator && "PushManager" in window && "Notification" in window`.
- `isIosDevice()` (`L15-L25`) & `isStandalonePwa()` (`L27-L37`): Detects iOS Safari outside Home Screen standalone mode so UI prompts the user to install the PWA first.
- `urlBase64ToUint8Array(base64String)` (`L39-L55`): Converts URL-safe Base64 VAPID public key to `Uint8Array<ArrayBuffer>` for `PushManager.subscribe()`.
- `cleanupPushSubscriptionOnLogout()` (`L62-L94`): Unsubscribes browser `PushManager` and calls `deletePushSubscription` with a `4000ms` timeout, swallowing errors so offline logout still succeeds.

#### 3. Push Hook (`frontend/src/features/notifications/use-push-notifications.ts`)
- `usePushNotifications()` (`L50-L271`):
  - Tracks `isSupported`, `permission`, `isSubscribed`, `isLoading`, `isPending`, `isIosInstallRequired`, and `error`.
  - Subscribes to `navigator.permissions.query({ name: "notifications" })` `"change"` event (`L120-L148`).
  - `subscribe()` (`L150-L220`): Requests `Notification.requestPermission()`, gets active Service Worker, fetches VAPID key if not already subscribed, calls `pushManager.subscribe({ userVisibleOnly: true, applicationServerKey })`, and saves to backend (rolling back browser subscription if backend save fails).
  - `unsubscribe()` (`L222-L257`): Calls `subscription.unsubscribe()` and `deletePushSubscription(endpoint)`.

#### 4. Service Worker (`frontend/src/sw.ts`) & PWA Config (`frontend/vite.config.ts`)
- **Workbox Precaching & SPA Routing (`sw.ts:L15-L28`)**:
  - `cleanupOutdatedCaches()` + `precacheAndRoute(self.__WB_MANIFEST)`.
  - `NavigationRoute` serving `index.html` while denylisting `/api/*`, `/socket.io/*`, and static file extensions.
- **`push` Event (`sw.ts:L65-L108`)**:
  - Checks `self.clients.matchAll({ type: "window", includeUncontrolled: true })`. If **any** app window has `visibilityState === "visible"`, suppresses the OS notification (`L76-L81`).
  - Otherwise calls `self.registration.showNotification(title, { body, icon: "/icon-192.png", badge: "/badge-96.png", tag: conversationId, renotify: true, data })`.
- **`notificationclick` Event (`sw.ts:L110-L160`)**:
  - Closes notification, targets `/conversations/${conversationId}` (or `/`), focuses existing window client and calls `client.navigate(targetUrl)` (falling back to `postMessage({ type: "NOTIFICATION_CLICK", ... })`), or opens a new window via `self.clients.openWindow`.
- **`pushsubscriptionchange` Event (`sw.ts:L164-L199`)**:
  - Attempts to re-subscribe with `oldSubscription.options.applicationServerKey` and posts `{ type: "PUSH_SUBSCRIPTION_CHANGED", subscription }` to open window clients.

---

### C) Types & Schemas

- **Backend**: `PushSubscriptionInput`, `DeletePushSubscriptionInput` (`push.schemas.ts:L20, L26`, enforces `https://` endpoint URLs), `IPushSubscription` (`push.model.ts:L3-L14`), `PushMessagePayload` (`push.service.ts:L20-L27`), `PushLogger = Pick<Logger, "error" | "warn">` (`L29`).
- **Frontend**: `PushPermissionState = NotificationPermission | "unsupported"` (`use-push-notifications.ts:L15`), `UsePushNotificationsResult` (`L17-L28`), `ExtendedNotificationOptions` & `PushSubscriptionChangeEvent` (`sw.ts:L41-L48`).

---

## 2) Actual Usage (Endpoints & Wiring)

| Endpoint | Frontend Caller | Backend Route & Service | Result |
| :--- | :--- | :--- | :--- |
| `GET /api/push/vapid-public-key` | `usePushNotifications.subscribe` (`L176`) -> `getVapidPublicKey` (`push.service.ts:L16`) | `push.routes.ts:L29` (`requireAuth`) | Returns `{ publicKey }` or `503` if VAPID env vars are missing. |
| `POST /api/push/subscriptions` | `usePushNotifications.subscribe` (`L194`) -> `savePushSubscription` (`push.service.ts:L23`) | `push.routes.ts:L42` (`requireAuth`, `pushSubscriptionSchema`) -> `upsertPushSubscription()` | Returns `200 { subscription }`. |
| `DELETE /api/push/subscriptions` | `usePushNotifications.unsubscribe` (`L242`) & `cleanupPushSubscriptionOnLogout` (`push.utils.ts:L87`) | `push.routes.ts:L62` (`requireAuth`, `deletePushSubscriptionSchema`) -> `deletePushSubscription()` | Returns `204`. |

---

## 3) Complete Flow

1. User navigates to `/settings/security` (`SecuritySettingsPage.tsx:L106`) and clicks **"تفعيل الإشعارات"** in `PushNotificationsCard.tsx:L149`.
2. `usePushNotifications.subscribe()` requests browser permission (`Notification.requestPermission()`), fetches `GET /api/push/vapid-public-key`, subscribes via `pushManager.subscribe`, and posts `{ endpoint, keys: { p256dh, auth } }` to `POST /api/push/subscriptions`.
3. Later, User A sends `"هل أنت متاح؟"` while User B's app tab is closed or hidden.
4. `notifyMessageCreated` (`message.notifications.ts:L97`) calls `sendPushToUser` -> `web-push.sendNotification(...)`.
5. User B's Service Worker (`sw.ts:L65`) receives `"push"`, checks no window is `visible`, and displays `"أحمد محمد"` / `"هل أنت متاح؟"`.
6. User B clicks the notification (`sw.ts:L110`), which focuses/opens `/conversations/${conversationId}`.

```mermaid
sequenceDiagram
  actor UserB as User B (Hidden Tab)
  participant SW as Service Worker (sw.ts)
  participant BE as message.notifications & push.service (BE)
  participant PushSvc as Browser Push Service

  BE->>PushSvc: web-push sendNotification(subscription, payload)
  PushSvc-->>SW: "push" event
  SW->>SW: Check clients visibilityState
  alt No visible app tab
    SW->>UserB: showNotification(senderName, body)
    UserB->>SW: Click notification
    SW->>UserB: Focus/open /conversations/:id
  end
```

---

## 4) Unusual Patterns, Error Handling & Caveats

- **Ownership Transfer on Shared Browser (`push.service.ts:L81-L94`)**: `upsertPushSubscription` keys on `endpoint` (unique) and `$set`s `userId`, so switching accounts on the same browser cleanly transfers the push endpoint to the new user.
- **Rollback on Save Failure (`use-push-notifications.ts:L198-L202`)**: If saving the newly created browser subscription to `POST /api/push/subscriptions` fails, the hook automatically calls `subscription.unsubscribe()` so the browser and server don't get out of sync.
- **Caveat — `pushsubscriptionchange` Re-sync**: `sw.ts:L162-L199` posts `PUSH_SUBSCRIPTION_CHANGED` to open window clients because `accessToken` is in-memory only, **but there is no listener in the frontend app** (`client`/`usePushNotifications`) handling `"PUSH_SUBSCRIPTION_CHANGED"` or `"NOTIFICATION_CLICK"` `postMessage` fallbacks.
