import { WifiOffIcon } from "lucide-react";
import { useAuthStore, useConnectionStore, useOutboxStore } from "@/stores";

/**
 * Visible Level 3 banner shown when the realtime socket stays down past the
 * grace delay or the browser goes offline and REST polling fallback takes over.
 */
export function ConnectivityBanner() {
  const authStatus = useAuthStore((state) => state.status);
  const isRestFallbackActive = useConnectionStore(
    (state) => state.isRestFallbackActive,
  );
  const browserOnline = useConnectionStore((state) => state.browserOnline);
  const outboxCount = useOutboxStore((state) => state.items.length);

  if (authStatus !== "authenticated" || !isRestFallbackActive || browserOnline) {
    return null;
  }

  return (
    <div
      role="status"
      aria-live="polite"
      className="flex flex-wrap items-center justify-between gap-2 border-b border-amber-500/30 bg-amber-500/10 px-4 py-2 text-xs text-amber-950 dark:text-amber-200"
    >
      <div className="flex min-w-0 items-center gap-2">
        <WifiOffIcon
          className="size-4 shrink-0 text-amber-700 dark:text-amber-300"
          aria-hidden="true"
        />
        <span className="font-medium">
          لا يوجد اتصال بالإنترنت. ستُحفظ الرسائل الجديدة وتُرسل تلقائياً عند
          عودة الشبكة.
        </span>
        {outboxCount > 0 ? (
          <span className="rounded-full bg-amber-500/20 px-2 py-0.5 font-medium tabular-nums">
            {outboxCount} بانتظار الإرسال
          </span>
        ) : null}
      </div>
    </div>
  );
}
