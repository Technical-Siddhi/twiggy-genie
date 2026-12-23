import "dotenv/config";

export interface AppConfig {
  nodeEnv: string;
  port: number;
  host: string;
  logLevel: string;
  jwtSecret: string;
  jwtExpiresIn: string;
  corsOrigins: string[];
  confirmationTtlMinutes: number;
  highValueReconfirmThreshold: number;
  orderSimulatorIntervalMs: number;
  orderSimulatorEnabled: boolean;
  rateLimitMax: number;
  rateLimitTimeWindow: string;
  bcryptRounds: number;
  llmProvider: "gemini" | "mock";
  geminiApiKey: string | null;
  geminiModel: string;
  mcpPublicUrl: string | null;
}

export function loadConfig(overrides: Partial<AppConfig> = {}): AppConfig {
  const nodeEnv = overrides.nodeEnv ?? process.env.NODE_ENV ?? "development";
  const envSecret = process.env.JWT_SECRET;

  if (!overrides.jwtSecret && nodeEnv === "production" && (!envSecret || envSecret.length < 32)) {
    throw new Error("JWT_SECRET must be set to a strong value (>= 32 chars) in production.");
  }

  // In development/test only, fall back to a process-local random secret when JWT_SECRET is absent
  // so no hardcoded weak secret is ever committed or reused.
  const jwtSecret =
    overrides.jwtSecret ??
    envSecret ??
    `dev-ephemeral-${process.pid}-${Date.now()}-${Math.random().toString(36).slice(2)}`;

  const rawCors = process.env.CORS_ORIGIN ?? "http://localhost:5173";
  const corsOrigins =
    overrides.corsOrigins ??
    rawCors
      .split(",")
      .map((s) => s.trim())
      .filter(Boolean);

  return {
    nodeEnv,
    port: overrides.port ?? Number(process.env.PORT ?? 3000),
    host: overrides.host ?? process.env.HOST ?? "0.0.0.0",
    logLevel: overrides.logLevel ?? process.env.LOG_LEVEL ?? "info",
    jwtSecret,
    jwtExpiresIn: overrides.jwtExpiresIn ?? process.env.JWT_EXPIRES_IN ?? "1h",
    corsOrigins,
    confirmationTtlMinutes:
      overrides.confirmationTtlMinutes ?? Number(process.env.CONFIRMATION_TTL_MINUTES ?? 10),
    highValueReconfirmThreshold:
      overrides.highValueReconfirmThreshold ??
      Number(process.env.HIGH_VALUE_RECONFIRM_THRESHOLD ?? 2000),
    orderSimulatorIntervalMs:
      overrides.orderSimulatorIntervalMs ??
      Number(process.env.ORDER_SIMULATOR_INTERVAL_MS ?? 15000),
    orderSimulatorEnabled:
      overrides.orderSimulatorEnabled ??
      (process.env.ORDER_SIMULATOR_ENABLED !== "false" && nodeEnv !== "test"),
    rateLimitMax: overrides.rateLimitMax ?? Number(process.env.RATE_LIMIT_MAX ?? 120),
    rateLimitTimeWindow: overrides.rateLimitTimeWindow ?? "1 minute",
    bcryptRounds: overrides.bcryptRounds ?? (nodeEnv === "test" ? 4 : 10),
    llmProvider:
      overrides.llmProvider ??
      (process.env.LLM_PROVIDER === "mock" ? "mock" : "gemini"),
    geminiApiKey: overrides.geminiApiKey ?? process.env.GEMINI_API_KEY ?? null,
    geminiModel: overrides.geminiModel ?? process.env.GEMINI_MODEL ?? "gemini-3.5-flash-lite",
    mcpPublicUrl: overrides.mcpPublicUrl ?? process.env.MCP_PUBLIC_URL ?? null,
  };
}
