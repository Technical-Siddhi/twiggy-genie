import { z } from "zod";

export const ChatRequestSchema = z.object({
  message: z.string().trim().min(1).max(2000),
  conversation_id: z.string().uuid().optional(),
});

export const ConversationIdParamsSchema = z.object({
  id: z.string().uuid(),
});

export const OrderStreamParamsSchema = z.object({
  id: z.string().uuid(),
});

export type ChatRequestInput = z.infer<typeof ChatRequestSchema>;
