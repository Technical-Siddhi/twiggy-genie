import { z } from "zod";

export const PreviewOrderSchema = z.object({
  delivery_address: z.string().trim().min(3).max(500).optional(),
  lat: z.number().min(-90).max(90).optional(),
  lng: z.number().min(-180).max(180).optional(),
});

export const ConfirmationIdParamsSchema = z.object({
  confirmationId: z.string().uuid(),
});

export const PlaceOrderSchema = z.object({
  confirmation_id: z.string().uuid(),
  idempotency_key: z.string().trim().min(1).max(100),
});

export const OrderIdParamsSchema = z.object({
  id: z.string().uuid(),
});

export const CancelOrderSchema = z.object({
  reason: z.string().trim().max(300).optional(),
});

export type PreviewOrderInput = z.infer<typeof PreviewOrderSchema>;
export type PlaceOrderInput = z.infer<typeof PlaceOrderSchema>;
export type CancelOrderInput = z.infer<typeof CancelOrderSchema>;
