import type { FastifyInstance, preHandlerHookHandler } from "fastify";
import type { ZodTypeProvider } from "fastify-type-provider-zod";
import {
  CancelOrderSchema,
  ConfirmationIdParamsSchema,
  OrderIdParamsSchema,
  PlaceOrderSchema,
  PreviewOrderSchema,
} from "./schemas.js";
import type { OrderService } from "./service.js";

export function registerOrderRoutes(
  app: FastifyInstance,
  orderService: OrderService,
  requireAuth: preHandlerHookHandler,
) {
  const typed = app.withTypeProvider<ZodTypeProvider>();

  // POST /api/orders/preview
  typed.post(
    "/api/orders/preview",
    {
      preHandler: [requireAuth],
      schema: { body: PreviewOrderSchema.default({}) },
    },
    async (request, reply) => {
      const preview = await orderService.previewOrder(request.authUser!.id, request.body);
      return reply.status(201).send(preview);
    },
  );

  // POST /api/orders/confirmations/:confirmationId/reconfirm (second explicit confirm for > ₹2,000)
  typed.post(
    "/api/orders/confirmations/:confirmationId/reconfirm",
    {
      preHandler: [requireAuth],
      schema: { params: ConfirmationIdParamsSchema },
    },
    async (request) => {
      return orderService.reconfirmHighValueOrder(
        request.authUser!.id,
        request.params.confirmationId,
      );
    },
  );

  // POST /api/orders
  typed.post(
    "/api/orders",
    {
      preHandler: [requireAuth],
      schema: { body: PlaceOrderSchema },
    },
    async (request, reply) => {
      const order = await orderService.placeOrder(request.authUser!.id, request.body, "USER");
      return reply.status(order.idempotent_replay ? 200 : 201).send(order);
    },
  );

  // GET /api/orders
  typed.get("/api/orders", { preHandler: [requireAuth] }, async (request) => {
    return orderService.listOrders(request.authUser!.id);
  });

  // GET /api/orders/:id/track
  typed.get(
    "/api/orders/:id/track",
    {
      preHandler: [requireAuth],
      schema: { params: OrderIdParamsSchema },
    },
    async (request) => {
      return orderService.trackOrder(request.authUser!.id, request.params.id);
    },
  );

  // POST /api/orders/:id/cancel
  typed.post(
    "/api/orders/:id/cancel",
    {
      preHandler: [requireAuth],
      schema: { params: OrderIdParamsSchema, body: CancelOrderSchema.default({}) },
    },
    async (request) => {
      return orderService.cancelOrder(request.authUser!.id, request.params.id, request.body, "USER");
    },
  );
}
