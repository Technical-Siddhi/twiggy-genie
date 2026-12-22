import type { FastifyInstance, preHandlerHookHandler } from "fastify";
import type { ZodTypeProvider } from "fastify-type-provider-zod";
import {
  GetMenuQuerySchema,
  RestaurantIdParamsSchema,
  SearchDishesQuerySchema,
  SearchRestaurantsQuerySchema,
} from "./schemas.js";
import type { CatalogService } from "./service.js";

export function registerCatalogRoutes(
  app: FastifyInstance,
  catalogService: CatalogService,
  requireAuth: preHandlerHookHandler,
) {
  const typed = app.withTypeProvider<ZodTypeProvider>();

  // GET /api/restaurants
  typed.get(
    "/api/restaurants",
    {
      preHandler: [requireAuth],
      schema: { querystring: SearchRestaurantsQuerySchema },
    },
    async (request) => {
      return catalogService.searchRestaurants(request.query, request.authUser!.id);
    },
  );

  // GET /api/restaurants/:id
  typed.get(
    "/api/restaurants/:id",
    {
      preHandler: [requireAuth],
      schema: { params: RestaurantIdParamsSchema },
    },
    async (request) => {
      return catalogService.getRestaurantById(request.params.id, request.authUser!.id);
    },
  );

  // GET /api/restaurants/:id/menu
  typed.get(
    "/api/restaurants/:id/menu",
    {
      preHandler: [requireAuth],
      schema: { params: RestaurantIdParamsSchema, querystring: GetMenuQuerySchema },
    },
    async (request) => {
      return catalogService.getMenu(request.params.id, request.query, request.authUser!.id);
    },
  );

  // GET /api/dishes/search
  typed.get(
    "/api/dishes/search",
    {
      preHandler: [requireAuth],
      schema: { querystring: SearchDishesQuerySchema },
    },
    async (request) => {
      return catalogService.searchDishes(request.query, request.authUser!.id);
    },
  );
}
