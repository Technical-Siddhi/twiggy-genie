import { z } from "zod";

export const AddToCartSchema = z.object({
  dish_id: z.string().trim().min(1).max(32),
  quantity: z.number().int().min(1).max(20).default(1),
  notes: z.string().trim().max(250).optional(),
  replace_cart: z.boolean().optional().default(false),
});

export const UpdateCartItemSchema = z.object({
  quantity: z.number().int().min(0).max(20),
  notes: z.string().trim().max(250).nullable().optional(),
});

export const CartItemIdParamsSchema = z.object({
  itemId: z.string().uuid(),
});

export type AddToCartInput = z.infer<typeof AddToCartSchema>;
export type UpdateCartItemInput = z.infer<typeof UpdateCartItemSchema>;
