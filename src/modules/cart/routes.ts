import type { FastifyInstance, preHandlerHookHandler } from "fastify";
import type { ZodTypeProvider } from "fastify-type-provider-zod";
import {
  AddToCartSchema,
  CartItemIdParamsSchema,
  UpdateCartItemSchema,
} from "./schemas.js";
import type { CartService } from "./service.js";

export function registerCartRoutes(
  app: FastifyInstance,
  cartService: CartService,
  requireAuth: preHandlerHookHandler,
) {
  const typed = app.withTypeProvider<ZodTypeProvider>();

  // GET /api/cart
  typed.get("/api/cart", { preHandler: [requireAuth] }, async (request) => {
    return cartService.viewCart(request.authUser!.id);
  });

  // POST /api/cart/items
  typed.post(
    "/api/cart/items",
    {
      preHandler: [requireAuth],
      schema: { body: AddToCartSchema },
    },
    async (request, reply) => {
      const cart = await cartService.addToCart(request.authUser!.id, request.body);
      return reply.status(201).send(cart);
    },
  );

  // PATCH /api/cart/items/:itemId
  typed.patch(
    "/api/cart/items/:itemId",
    {
      preHandler: [requireAuth],
      schema: { params: CartItemIdParamsSchema, body: UpdateCartItemSchema },
    },
    async (request) => {
      return cartService.updateCartItem(request.authUser!.id, request.params.itemId, request.body);
    },
  );

  // DELETE /api/cart/items/:itemId
  typed.delete(
    "/api/cart/items/:itemId",
    {
      preHandler: [requireAuth],
      schema: { params: CartItemIdParamsSchema },
    },
    async (request) => {
      return cartService.removeCartItem(request.authUser!.id, request.params.itemId);
    },
  );

  // DELETE /api/cart
  typed.delete("/api/cart", { preHandler: [requireAuth] }, async (request) => {
    return cartService.clearCart(request.authUser!.id);
  });
}
