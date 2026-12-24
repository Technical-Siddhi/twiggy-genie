import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
  type ReactNode,
} from "react";
import { api, ApiError } from "../lib/api";
import type { AuthUser, DietType, UserProfile } from "../lib/types";

const TOKEN_STORAGE_KEY = "twiggy_genie_token";

interface AuthContextValue {
  token: string | null;
  user: AuthUser | null;
  loading: boolean;
  sessionError: string | null;
  login: (email: string, password: string) => Promise<void>;
  register: (payload: {
    email: string;
    password: string;
    full_name: string;
    city: string;
    address?: string;
    diet: DietType;
    allergens: string[];
    default_budget?: number;
  }) => Promise<void>;
  logout: () => void;
  updateProfile: (payload: {
    city?: string;
    address?: string | null;
    diet?: DietType;
    allergens?: string[];
    default_budget?: number | null;
  }) => Promise<UserProfile>;
  refreshUser: () => Promise<void>;
}

const AuthContext = createContext<AuthContextValue | null>(null);

export function AuthProvider({ children }: { children: ReactNode }) {
  const [token, setToken] = useState<string | null>(() =>
    typeof window !== "undefined" ? window.localStorage.getItem(TOKEN_STORAGE_KEY) : null,
  );
  const [user, setUser] = useState<AuthUser | null>(null);
  const [loading, setLoading] = useState<boolean>(() => Boolean(token));
  const [sessionError, setSessionError] = useState<string | null>(null);

  const persistToken = useCallback((next: string | null) => {
    setToken(next);
    if (typeof window !== "undefined") {
      if (next) window.localStorage.setItem(TOKEN_STORAGE_KEY, next);
      else window.localStorage.removeItem(TOKEN_STORAGE_KEY);
    }
  }, []);

  const refreshUser = useCallback(async () => {
    if (!token) {
      setUser(null);
      setSessionError(null);
      setLoading(false);
      return;
    }
    setLoading(true);
    setSessionError(null);
    try {
      const me = await api.me(token);
      setUser(me);
    } catch (err) {
      // Only clear stored session on actual auth rejection (401/403).
      // Transient 5xx/network errors (e.g. Render free-tier cold start) preserve the token.
      if (err instanceof ApiError && (err.status === 401 || err.status === 403)) {
        persistToken(null);
        setUser(null);
        setSessionError(null);
      } else {
        setSessionError(
          err instanceof Error
            ? err.message
            : "Could not reach the server. Please retry in a few seconds.",
        );
      }
    } finally {
      setLoading(false);
    }
  }, [token, persistToken]);

  useEffect(() => {
    void refreshUser();
  }, [refreshUser]);

  const login = useCallback(
    async (email: string, password: string) => {
      const res = await api.login({ email, password });
      persistToken(res.token);
      setUser(res.user);
    },
    [persistToken],
  );

  const register = useCallback(
    async (payload: {
      email: string;
      password: string;
      full_name: string;
      city: string;
      address?: string;
      diet: DietType;
      allergens: string[];
      default_budget?: number;
    }) => {
      const res = await api.register(payload);
      persistToken(res.token);
      setUser(res.user);
    },
    [persistToken],
  );

  const logout = useCallback(() => {
    persistToken(null);
    setUser(null);
    setSessionError(null);
  }, [persistToken]);

  const updateProfile = useCallback(
    async (payload: {
      city?: string;
      address?: string | null;
      diet?: DietType;
      allergens?: string[];
      default_budget?: number | null;
    }) => {
      if (!token) throw new Error("Not authenticated");
      const profile = await api.updateProfile(token, payload);
      setUser((prev) => (prev ? { ...prev, profile } : prev));
      return profile;
    },
    [token],
  );

  const value = useMemo(
    () => ({
      token,
      user,
      loading,
      sessionError,
      login,
      register,
      logout,
      updateProfile,
      refreshUser,
    }),
    [token, user, loading, sessionError, login, register, logout, updateProfile, refreshUser],
  );

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

export function useAuth(): AuthContextValue {
  const ctx = useContext(AuthContext);
  if (!ctx) throw new Error("useAuth must be used inside AuthProvider");
  return ctx;
}
