-- Additive migration: persist active group ordering constraints on conversations
ALTER TABLE "conversations"
    ADD COLUMN "group_constraints_json" JSONB;
