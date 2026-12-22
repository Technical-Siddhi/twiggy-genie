import type { FastifyInstance, preHandlerHookHandler } from "fastify";
import type { ZodTypeProvider } from "fastify-type-provider-zod";
import {
  EvalTokenRequestSchema,
  LoginSchema,
  RegisterSchema,
  UpdateProfileSchema,
} from "./schemas.js";
import type { AuthService } from "./service.js";

export function registerAuthRoutes(
  app: FastifyInstance,
  authService: AuthService,
  requireAuth: preHandlerHookHandler,
) {
  const typed = app.withTypeProvider<ZodTypeProvider>();

  // POST /api/auth/register
  typed.post(
    "/api/auth/register",
    {
      schema: { body: RegisterSchema },
      config: { rateLimit: { max: 20, timeWindow: "1 minute" } },
    },
    async (request, reply) => {
      const result = await authService.register(request.body);
      return reply.status(201).send(result);
    },
  );

  // POST /api/auth/login
  typed.post(
    "/api/auth/login",
    {
      schema: { body: LoginSchema },
      config: { rateLimit: { max: 30, timeWindow: "1 minute" } },
    },
    async (request) => {
      return authService.login(request.body);
    },
  );

  // EXACT MANDATORY CHALLENGE ENDPOINT: POST /api/eval/token
  typed.post(
    "/api/eval/token",
    {
      schema: { body: EvalTokenRequestSchema },
      config: { rateLimit: { max: 120, timeWindow: "1 minute" } },
    },
    async (request, reply) => {
      const result = await authService.createEvalToken(request.body);
      return reply.status(201).send(result);
    },
  );

  // GET /api/auth/me
  typed.get("/api/auth/me", { preHandler: [requireAuth] }, async (request) => {
    return authService.getMe(request.authUser!.id);
  });

  // GET /api/profile
  typed.get("/api/profile", { preHandler: [requireAuth] }, async (request) => {
    const me = await authService.getMe(request.authUser!.id);
    return me.profile;
  });

  // PATCH /api/profile
  typed.patch(
    "/api/profile",
    {
      preHandler: [requireAuth],
      schema: { body: UpdateProfileSchema },
    },
    async (request) => {
      const updated = await authService.updateProfile(request.authUser!.id, request.body);
      return updated.profile;
    },
  );
}
