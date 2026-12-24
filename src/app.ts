import Fastify from "fastify";
import cors from "@fastify/cors";
import helmet from "@fastify/helmet";
import rateLimit from "@fastify/rate-limit";
import {
  hasZodFastifySchemaValidationErrors,
  isResponseSerializationError,
  serializerCompiler,
  validatorCompiler,
} from "fastify-type-provider-zod";
import type pg from "pg";
import type { PrismaClient } from "./generated/prisma/client.js";
import { loadConfig, type AppConfig } from "./lib/config.js";
import { AppError, isAppError } from "./lib/errors.js";
import { createPrismaClient } from "./lib/prisma.js";
import { registerMcpRoutes } from "./mcp/routes.js";
import { GenieAgent } from "./modules/agent/agent.js";
import { GeminiProvider } from "./modules/agent/providers/gemini.js";
import { MockProvider } from "./modules/agent/providers/mock.js";
import { registerAgentRoutes } from "./modules/agent/routes.js";
import { ConversationStore } from "./modules/agent/store.js";
import type { LLMProvider } from "./modules/agent/types.js";
import { registerAuthRoutes } from "./modules/auth/routes.js";
import { AuthService } from "./modules/auth/service.js";
import { registerCartRoutes } from "./modules/cart/routes.js";
import { CartService } from "./modules/cart/service.js";
import { registerCatalogRoutes } from "./modules/catalog/routes.js";
import { CatalogService } from "./modules/catalog/service.js";
import { registerOrderRoutes } from "./modules/orders/routes.js";
import { OrderService } from "./modules/orders/service.js";
import { OrderStatusSimulator } from "./modules/orders/simulator.js";
import { registerAuthDecorator } from "./plugins/auth.js";

export interface BuiltApp {
  app: ReturnType<typeof Fastify>;
  config: AppConfig;
  prisma: PrismaClient;
  pool: pg.Pool | null;
  services: {
    auth: AuthService;
    catalog: CatalogService;
    cart: CartService;
    orders: OrderService;
  };
  simulator: OrderStatusSimulator;
  conversationStore: ConversationStore;
}

export interface BuildAppOptions {
  prisma?: PrismaClient;
  pool?: pg.Pool | null;
  config?: Partial<AppConfig>;
  llmProvider?: LLMProvider;
}

export async function buildApp(options: BuildAppOptions = {}): Promise<BuiltApp> {
  const config = loadConfig(options.config);

  let prisma: PrismaClient;
  let pool: pg.Pool | null = options.pool ?? null;
  if (options.prisma) {
    prisma = options.prisma;
  } else {
    const created = createPrismaClient();
    prisma = created.prisma;
    pool = created.pool;
  }

  const app = Fastify({
    logger:
      config.nodeEnv === "test"
        ? false
        : {
            level: config.logLevel,
            redact: [
              "req.headers.authorization",
              "req.headers.cookie",
              "req.body.password",
              "res.headers['set-cookie']",
            ],
          },
    bodyLimit: 256 * 1024,
  });

  app.setValidatorCompiler(validatorCompiler);
  app.setSerializerCompiler(serializerCompiler);

  await app.register(helmet, { contentSecurityPolicy: false });
  await app.register(cors, {
    origin: (origin, cb) => {
      // Never permit wildcard "*" credentialed CORS reflection in production.
      const allowWildcard =
        config.nodeEnv !== "production" && config.corsOrigins.includes("*");
      if (!origin || allowWildcard || (origin !== "*" && config.corsOrigins.includes(origin))) {
        cb(null, true);
        return;
      }
      cb(null, false);
    },
    credentials: true,
    methods: ["GET", "POST", "PATCH", "DELETE", "OPTIONS"],
    allowedHeaders: ["Content-Type", "Authorization", "Accept", "Mcp-Session-Id"],
    exposedHeaders: ["Mcp-Session-Id"],
  });

  await app.register(rateLimit, {
    global: true,
    max: config.rateLimitMax,
    timeWindow: config.rateLimitTimeWindow,
    errorResponseBuilder: () => ({
      error: {
        code: "RATE_LIMITED",
        message: "Too many requests. Please slow down and try again.",
      },
    }),
  });

  // Clean structured error handler (never leaks stack traces or SQL internals)
  app.setErrorHandler((err, request, reply) => {
    if (isAppError(err)) {
      return reply.status(err.statusCode).send({
        error: {
          code: err.code,
          message: err.message,
          ...(err.details ? { details: err.details } : {}),
        },
      });
    }

    if (hasZodFastifySchemaValidationErrors(err)) {
      return reply.status(400).send({
        error: {
          code: "VALIDATION_ERROR",
          message: "Request validation failed.",
          details: { issues: err.validation },
        },
      });
    }

    if (isResponseSerializationError(err)) {
      request.log.error(err, "Response serialization mismatch");
      return reply.status(500).send({
        error: {
          code: "INTERNAL_ERROR",
          message: "Unexpected response serialization error.",
        },
      });
    }

    const status =
      typeof (err as { statusCode?: number }).statusCode === "number"
        ? (err as { statusCode: number }).statusCode
        : 500;
    if (status === 429) {
      return reply.status(429).send({
        error: {
          code: "RATE_LIMITED",
          message: "Too many requests. Please slow down and try again.",
        },
      });
    }

    request.log.error(err, "Unhandled error");
    return reply.status(500).send({
      error: {
        code: "INTERNAL_ERROR",
        message: "An unexpected internal error occurred.",
      },
    });
  });

  app.setNotFoundHandler((_request, reply) => {
    return reply.status(404).send({
      error: { code: "NOT_FOUND", message: "Route not found." },
    });
  });

  // Reusable domain services (also consumed directly by Milestone 5 Remote MCP Server!)
  const authService = new AuthService(prisma, config);
  const catalogService = new CatalogService(prisma);
  const cartService = new CartService(prisma);
  const simulator = new OrderStatusSimulator(prisma, config.orderSimulatorIntervalMs);
  const orderService = new OrderService(prisma, config, simulator);

  const requireAuth = registerAuthDecorator(app, config.jwtSecret);

  // Health endpoints
  app.get("/health", async () => ({
    status: "ok",
    uptime_seconds: Math.round(process.uptime()),
    timestamp: new Date().toISOString(),
  }));

  app.get("/health/ready", async (_request, reply) => {
    try {
      await prisma.$queryRaw`SELECT 1`;
      return { status: "ready", database: "connected" };
    } catch {
      return reply.status(503).send({
        error: { code: "INTERNAL_ERROR", message: "Database readiness check failed." },
      });
    }
  });

  // Feature routes
  registerAuthRoutes(app, authService, requireAuth);
  registerCatalogRoutes(app, catalogService, requireAuth);
  registerCartRoutes(app, cartService, requireAuth);
  registerOrderRoutes(app, orderService, requireAuth);

  // Remote Streamable HTTP MCP endpoint (/mcp) reusing domain services directly
  registerMcpRoutes(
    app,
    { catalog: catalogService, cart: cartService, orders: orderService },
    config.jwtSecret,
  );

  // Genie AI Agent & SSE streaming routes (/api/chat, /api/conversations, /api/orders/:id/events)
  const conversationStore = new ConversationStore(prisma);
  let cachedAgent: GenieAgent | null = null;
  const getAgent = (): GenieAgent => {
    if (cachedAgent) return cachedAgent;
    let provider: LLMProvider;
    if (options.llmProvider) {
      provider = options.llmProvider;
    } else if (config.llmProvider === "mock") {
      if (config.nodeEnv === "production") {
        throw new AppError(
          503,
          "INTERNAL_ERROR",
          "MockProvider cannot be used in production. Configure GEMINI_API_KEY and LLM_PROVIDER=gemini.",
        );
      }
      provider = new MockProvider();
    } else {
      provider = new GeminiProvider({
        apiKey: config.geminiApiKey ?? "",
        model: config.geminiModel,
      });
    }
    cachedAgent = new GenieAgent(prisma, provider, conversationStore);
    return cachedAgent;
  };

  registerAgentRoutes(app, {
    getAgent,
    store: conversationStore,
    prisma,
    orders: orderService,
    simulator,
    requireAuth,
    resolveMcpUrl: () => {
      if (config.mcpPublicUrl) return config.mcpPublicUrl;
      const addr = app.server.address();
      if (addr && typeof addr === "object") {
        const host = addr.address === "0.0.0.0" || addr.address === "::" ? "127.0.0.1" : addr.address;
        return `http://${host}:${addr.port}/mcp`;
      }
      return `http://127.0.0.1:${config.port}/mcp`;
    },
  });

  if (config.orderSimulatorEnabled) {
    simulator.start();
  }

  app.addHook("onClose", async () => {
    simulator.stop();
    if (!options.prisma) {
      await prisma.$disconnect();
    }
    if (!options.pool && pool) {
      await pool.end();
    }
  });

  return {
    app,
    config,
    prisma,
    pool,
    services: {
      auth: authService,
      catalog: catalogService,
      cart: cartService,
      orders: orderService,
    },
    simulator,
    conversationStore,
  };
}
