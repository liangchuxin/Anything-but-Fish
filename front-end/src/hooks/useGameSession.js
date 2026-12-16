import { useAuth } from "../auth/AuthContext";

// The demo profile owns only game progress. Authentication and NPC chat always use the real session.
export function useGameSession() {
  const { user, loading, error, retry } = useAuth();
  if (import.meta.env.GAME_PREVIEW) return { playerId: "demo", loading: false, error: "" };
  return { playerId: user?.id ?? null, loading, error, retry };
}
