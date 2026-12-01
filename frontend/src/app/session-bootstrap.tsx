import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { RefreshCwIcon, WifiOffIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Spinner } from "@/components/ui/spinner";
import {
  getCurrentUser,
  isTransientAuthError,
  onAuthFailure,
  refreshSessionDetailed,
} from "@/lib/api";
import { socket } from "@/lib/socket";
import { useAuthStore, useConnectionStore, useOutboxStore } from "@/stores";
import { QUERY_KEYS } from "./query-client";

type RestoreOutcome = "authenticated" | "unauthenticated" | "offline";

let restoreInFlight: Promise<RestoreOutcome> | null = null;

async function restoreSessionOnce(
  onUserLoaded: (
    user: Awaited<ReturnType<typeof getCurrentUser>>["user"],
  ) => void,
): Promise<RestoreOutcome> {
  const currentStatus = useAuthStore.getState().status;
  if (currentStatus !== "checking") {
    return currentStatus;
  }

  if (restoreInFlight) {
    return restoreInFlight;
  }

  if (typeof navigator !== "undefined" && navigator.onLine === false) {
    return "offline";
  }

  restoreInFlight = (async (): Promise<RestoreOutcome> => {
    const { token, isTransientError } = await refreshSessionDetailed();
    if (!token) {
      return isTransientError ? "offline" : "unauthenticated";
    }

    try {
      const { user } = await getCurrentUser();
      onUserLoaded(user);
      useAuthStore.getState().setUser(user);
      return "authenticated";
    } catch (error) {
      if (isTransientAuthError(error)) {
        return "offline";
      }
      useAuthStore.getState().clearAuth();
      return "unauthenticated";
    }
  })().finally(() => {
    restoreInFlight = null;
  });

  return restoreInFlight;
}

export function SessionBootstrap({ children }: { children: ReactNode }) {
  const status = useAuthStore((state) => state.status);
  const queryClient = useQueryClient();
  const [isOfflineBlocked, setIsOfflineBlocked] = useState(false);
  const [isRetrying, setIsRetrying] = useState(false);
  const isMountedRef = useRef(true);

  useEffect(() => {
    isMountedRef.current = true;
    return () => {
      isMountedRef.current = false;
    };
  }, []);

  const runRestore = useCallback(async () => {
    setIsRetrying(true);
    const outcome = await restoreSessionOnce((user) => {
      queryClient.setQueryData(QUERY_KEYS.me, user);
    });
    if (!isMountedRef.current) {
      return;
    }
    setIsOfflineBlocked(outcome === "offline");
    setIsRetrying(false);
  }, [queryClient]);

  useEffect(() => {
    const unsubscribe = onAuthFailure(() => {
      socket.disconnect();
      useOutboxStore.getState().clearOutbox();
      useConnectionStore.getState().resetConnection();
      queryClient.clear();
    });

    void runRestore();

    return unsubscribe;
  }, [queryClient, runRestore]);

  useEffect(() => {
    if (
      status !== "checking" ||
      !isOfflineBlocked ||
      typeof window === "undefined"
    ) {
      return;
    }

    const handleOnline = () => {
      void runRestore();
    };

    window.addEventListener("online", handleOnline);
    return () => {
      window.removeEventListener("online", handleOnline);
    };
  }, [isOfflineBlocked, runRestore, status]);

  if (status === "checking" && isOfflineBlocked) {
    return (
      <div
        role="status"
        aria-live="polite"
        className="flex min-h-dvh flex-col items-center justify-center gap-4 bg-app-canvas p-6 text-center text-foreground"
      >
        <div className="flex size-12 items-center justify-center rounded-full bg-amber-500/15 text-amber-600 dark:text-amber-300">
          <WifiOffIcon className="size-6" aria-hidden="true" />
        </div>
        <div className="max-w-sm space-y-1.5">
          <h1 className="text-base font-semibold">
            تعذر التحقق من الجلسة بسبب انقطاع الاتصال بالإنترنت
          </h1>
          <p className="text-sm text-muted-foreground">
            سيتم إعادة المحاولة تلقائياً فور عودة الاتصال، أو يمكنك المحاولة
            يدوياً الآن.
          </p>
        </div>
        <div className="flex flex-wrap items-center justify-center gap-2">
          <Button
            type="button"
            onClick={() => {
              void runRestore();
            }}
            disabled={isRetrying}
            className="gap-2"
          >
            {isRetrying ? (
              <Spinner className="size-4" aria-hidden="true" />
            ) : (
              <RefreshCwIcon className="size-4" aria-hidden="true" />
            )}
            <span>إعادة المحاولة</span>
          </Button>
          <Button
            type="button"
            variant="outline"
            onClick={() => {
              useAuthStore.getState().clearAuth();
            }}
          >
            تسجيل الدخول
          </Button>
        </div>
      </div>
    );
  }

  if (status === "checking") {
    return (
      <div
        role="status"
        aria-live="polite"
        className="flex min-h-dvh flex-col items-center justify-center gap-3 bg-app-canvas p-6 text-foreground"
      >
        <Spinner className="size-7 text-primary" aria-hidden="true" />
        <p className="text-sm text-muted-foreground">
          جاري التحقق من الجلسة...
        </p>
      </div>
    );
  }

  return <>{children}</>;
}
