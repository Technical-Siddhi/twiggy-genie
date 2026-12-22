import type { FastifyInstance, FastifyRequest } from "fastify";
import jwt from "jsonwebtoken";
import type { UserRole } from "../generated/prisma/enums.js";
import { AppError } from "../lib/errors.js";

export interface AuthenticatedUser {
  id: string;
  email: string;
  role: UserRole;
  isEval?: boolean;
}

interface JwtPayloadShape {
  sub: string;
  email: string;
  role: UserRole;
  is_eval?: boolean;
}

declare module "fastify" {
  interface FastifyRequest {
    authUser: AuthenticatedUser | null;
  }
}

export function signAccessToken(
  user: AuthenticatedUser,
  secret: string,
  expiresIn: string,
): string {
  return jwt.sign(
    {
      email: user.email,
      role: user.role,
      ...(user.isEval ? { is_eval: true } : {}),
    },
    secret,
    {
      algorithm: "HS256",
      subject: user.id,
      expiresIn: expiresIn as jwt.SignOptions["expiresIn"],
      issuer: "twiggy-genie",
      audience: "twiggy-genie-api",
    },
  );
}

export function verifyAccessToken(token: string, secret: string): AuthenticatedUser {
  try {
    const decoded = jwt.verify(token, secret, {
      algorithms: ["HS256"],
      issuer: "twiggy-genie",
      audience: "twiggy-genie-api",
    }) as JwtPayloadShape;

    if (!decoded.sub || typeof decoded.sub !== "string") {
      throw new AppError(401, "UNAUTHENTICATED", "Invalid authentication token subject.");
    }
    return {
      id: decoded.sub,
      email: decoded.email,
      role: decoded.role ?? "USER",
      isEval: Boolean(decoded.is_eval),
    };
  } catch (err) {
    if (err instanceof AppError) throw err;
    throw new AppError(401, "UNAUTHENTICATED", "Invalid or expired Bearer token.");
  }
}

export function extractBearerToken(authorizationHeader: string | undefined): string {
  if (!authorizationHeader) {
    throw new AppError(401, "UNAUTHENTICATED", "Missing Authorization Bearer token.");
  }
  const match = authorizationHeader.match(/^Bearer\s+(\S+)$/i);
  if (!match) {
    throw new AppError(401, "UNAUTHENTICATED", "Authorization header must use Bearer <token>.");
  }
  return match[1];
}

export function registerAuthDecorator(app: FastifyInstance, jwtSecret: string) {
  app.decorateRequest("authUser", null);

  return async function requireAuth(request: FastifyRequest): Promise<void> {
    const token = extractBearerToken(request.headers.authorization);
    request.authUser = verifyAccessToken(token, jwtSecret);
  };
}
