import { randomBytes, randomUUID } from "node:crypto";
import bcrypt from "bcryptjs";
import type { PrismaClient } from "../../generated/prisma/client.js";
import type { AppConfig } from "../../lib/config.js";
import { AppError } from "../../lib/errors.js";
import { normalizeAllergen } from "../../lib/guardrails.js";
import { signAccessToken } from "../../plugins/auth.js";
import type {
  EvalTokenInput,
  LoginInput,
  RegisterInput,
  UpdateProfileInput,
} from "./schemas.js";

function sanitizeUserResponse(user: {
  id: string;
  email: string;
  fullName: string;
  role: string;
  isActive: boolean;
  createdAt: Date;
  profile: {
    address: string | null;
    city: string;
    diet: string;
    allergens: string[];
    defaultBudget: number | null;
    lat: number | null;
    lng: number | null;
    updatedAt: Date;
  } | null;
}) {
  return {
    id: user.id,
    email: user.email,
    full_name: user.fullName,
    role: user.role,
    is_active: user.isActive,
    created_at: user.createdAt.toISOString(),
    profile: user.profile
      ? {
          address: user.profile.address,
          city: user.profile.city,
          diet: user.profile.diet,
          allergens: user.profile.allergens,
          default_budget: user.profile.defaultBudget,
          lat: user.profile.lat,
          lng: user.profile.lng,
          updated_at: user.profile.updatedAt.toISOString(),
        }
      : null,
  };
}

export class AuthService {
  constructor(
    private readonly prisma: PrismaClient,
    private readonly config: AppConfig,
  ) {}

  async register(input: RegisterInput) {
    const email = input.email.toLowerCase();
    const existing = await this.prisma.user.findUnique({ where: { email } });
    if (existing) {
      throw new AppError(409, "EMAIL_ALREADY_EXISTS", "An account with this email already exists.");
    }

    const passwordHash = await bcrypt.hash(input.password, this.config.bcryptRounds);
    const allergens = [...new Set(input.allergens.map(normalizeAllergen).filter(Boolean))];

    const user = await this.prisma.$transaction(async (tx) => {
      const created = await tx.user.create({
        data: {
          email,
          passwordHash,
          fullName: input.full_name,
          role: "USER",
          profile: {
            create: {
              address: input.address ?? null,
              city: input.city,
              diet: input.diet,
              allergens,
              defaultBudget: input.default_budget ?? null,
              lat: input.lat ?? null,
              lng: input.lng ?? null,
            },
          },
          cart: {
            create: {},
          },
        },
        include: { profile: true },
      });
      return created;
    });

    const token = signAccessToken(
      { id: user.id, email: user.email, role: user.role },
      this.config.jwtSecret,
      this.config.jwtExpiresIn,
    );

    return { token, user: sanitizeUserResponse(user) };
  }

  async login(input: LoginInput) {
    const email = input.email.toLowerCase();
    const user = await this.prisma.user.findUnique({
      where: { email },
      include: { profile: true },
    });

    if (!user || !user.isActive) {
      throw new AppError(401, "INVALID_CREDENTIALS", "Invalid email or password.");
    }

    const match = await bcrypt.compare(input.password, user.passwordHash);
    if (!match) {
      throw new AppError(401, "INVALID_CREDENTIALS", "Invalid email or password.");
    }

    const token = signAccessToken(
      { id: user.id, email: user.email, role: user.role },
      this.config.jwtSecret,
      this.config.jwtExpiresIn,
    );

    return { token, user: sanitizeUserResponse(user) };
  }

  /**
   * Exact challenge evaluation endpoint implementation:
   * Creates a fresh isolated user with the requested profile and returns a Bearer JWT
   * compatible with both the Commerce API and Remote MCP Server (/mcp).
   */
  async createEvalToken(input: EvalTokenInput): Promise<{ token: string }> {
    const uniqueId = randomUUID();
    const email = `eval-${uniqueId}@eval.twiggy-genie.local`;
    const randomPasswordHash = await bcrypt.hash(
      randomBytes(24).toString("hex"),
      this.config.bcryptRounds,
    );
    const allergens = [...new Set(input.allergens.map(normalizeAllergen).filter(Boolean))];

    const user = await this.prisma.user.create({
      data: {
        email,
        passwordHash: randomPasswordHash,
        fullName: `Eval User (${input.city})`,
        role: "USER",
        profile: {
          create: {
            city: input.city,
            diet: input.diet,
            allergens,
            defaultBudget: input.budget,
            address: `${input.city} (Eval Delivery Address)`,
          },
        },
        cart: {
          create: {},
        },
      },
    });

    const token = signAccessToken(
      { id: user.id, email: user.email, role: user.role, isEval: true },
      this.config.jwtSecret,
      this.config.jwtExpiresIn,
    );

    return { token };
  }

  async getMe(userId: string) {
    const user = await this.prisma.user.findUnique({
      where: { id: userId },
      include: { profile: true },
    });
    if (!user || !user.isActive) {
      throw new AppError(401, "UNAUTHENTICATED", "Account not found or inactive.");
    }
    return sanitizeUserResponse(user);
  }

  async updateProfile(userId: string, input: UpdateProfileInput) {
    const user = await this.prisma.user.findUnique({
      where: { id: userId },
      include: { profile: true },
    });
    if (!user) {
      throw new AppError(404, "NOT_FOUND", "User not found.");
    }

    const allergens =
      input.allergens !== undefined
        ? [...new Set(input.allergens.map(normalizeAllergen).filter(Boolean))]
        : undefined;

    const updated = await this.prisma.$transaction(async (tx) => {
      if (input.full_name !== undefined) {
        await tx.user.update({
          where: { id: userId },
          data: { fullName: input.full_name },
        });
      }

      if (user.profile) {
        await tx.userProfile.update({
          where: { userId },
          data: {
            ...(input.address !== undefined ? { address: input.address } : {}),
            ...(input.city !== undefined ? { city: input.city } : {}),
            ...(input.diet !== undefined ? { diet: input.diet } : {}),
            ...(allergens !== undefined ? { allergens } : {}),
            ...(input.default_budget !== undefined ? { defaultBudget: input.default_budget } : {}),
            ...(input.lat !== undefined ? { lat: input.lat } : {}),
            ...(input.lng !== undefined ? { lng: input.lng } : {}),
          },
        });
      } else {
        await tx.userProfile.create({
          data: {
            userId,
            city: input.city ?? "Bengaluru",
            address: input.address ?? null,
            diet: input.diet ?? "nonveg",
            allergens: allergens ?? [],
            defaultBudget: input.default_budget ?? null,
            lat: input.lat ?? null,
            lng: input.lng ?? null,
          },
        });
      }

      return tx.user.findUniqueOrThrow({
        where: { id: userId },
        include: { profile: true },
      });
    });

    return sanitizeUserResponse(updated);
  }
}
