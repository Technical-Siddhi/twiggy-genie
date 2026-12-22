import "dotenv/config";
import { defineConfig } from "prisma/config";

export default defineConfig({
  schema: "prisma/schema.prisma",
  migrations: {
    path: "prisma/migrations",
    seed: "tsx prisma/seed.ts",
  },
  datasource: {
    // Uses DIRECT_URL when provided (recommended for migrations on pooled providers), else DATABASE_URL.
    // Falls back to empty string only so offline commands (validate/generate/migrate diff) work without secrets.
    url: process.env.DIRECT_URL ?? process.env.DATABASE_URL ?? "",
  },
});
