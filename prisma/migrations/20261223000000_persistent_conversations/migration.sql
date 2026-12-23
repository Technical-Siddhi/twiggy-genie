-- Non-destructive additive migration: Persistent Conversation History
-- Preserves all existing users, profiles, restaurants, dishes, carts, confirmations, and orders.

CREATE TABLE "conversations" (
    "id" UUID NOT NULL,
    "user_id" UUID NOT NULL,
    "title" VARCHAR(120) NOT NULL DEFAULT 'New conversation',
    "turn_count" INTEGER NOT NULL DEFAULT 0,
    "pending_confirmation_id" UUID,
    "confirmation_stage" VARCHAR(32) NOT NULL DEFAULT 'NONE',
    "confirmation_created_at_turn" INTEGER,
    "first_confirmed_at_turn" INTEGER,
    "second_confirmed_at_turn" INTEGER,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "conversations_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "conversations_turn_count_check" CHECK ("turn_count" >= 0),
    CONSTRAINT "conversations_confirmation_stage_check" CHECK (
        "confirmation_stage" IN ('NONE', 'AWAIT_FIRST_CONFIRM', 'AWAIT_SECOND_CONFIRM', 'READY_TO_PLACE')
    )
);

CREATE TABLE "conversation_messages" (
    "id" UUID NOT NULL,
    "conversation_id" UUID NOT NULL,
    "sequence" INTEGER NOT NULL,
    "role" VARCHAR(16) NOT NULL,
    "content" TEXT NOT NULL,
    "tool_calls_json" JSONB,
    "tool_results_json" JSONB,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "conversation_messages_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "conversation_messages_sequence_check" CHECK ("sequence" > 0),
    CONSTRAINT "conversation_messages_role_check" CHECK ("role" IN ('user', 'assistant', 'tool'))
);

CREATE INDEX "conversations_user_id_updated_at_idx" ON "conversations"("user_id", "updated_at");
CREATE INDEX "conversations_pending_confirmation_id_idx" ON "conversations"("pending_confirmation_id");
CREATE UNIQUE INDEX "conversation_messages_conversation_id_sequence_key" ON "conversation_messages"("conversation_id", "sequence");
CREATE INDEX "conversation_messages_conversation_id_sequence_idx" ON "conversation_messages"("conversation_id", "sequence");

ALTER TABLE "conversations"
    ADD CONSTRAINT "conversations_user_id_fkey"
    FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "conversations"
    ADD CONSTRAINT "conversations_pending_confirmation_id_fkey"
    FOREIGN KEY ("pending_confirmation_id") REFERENCES "order_confirmations"("id") ON DELETE SET NULL ON UPDATE CASCADE;

ALTER TABLE "conversation_messages"
    ADD CONSTRAINT "conversation_messages_conversation_id_fkey"
    FOREIGN KEY ("conversation_id") REFERENCES "conversations"("id") ON DELETE CASCADE ON UPDATE CASCADE;
