export {
  httpClient,
  isTransientAuthError,
  onAuthFailure,
  refreshSession,
  refreshSessionDetailed,
  type RefreshSessionResult,
} from "./http.client";
export { ApiError, extractMaxSessionsError, toApiError } from "./http.errors";
