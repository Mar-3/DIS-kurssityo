import { Router } from "express";
import { randomUUID } from "node:crypto";
import { AuthenticationError, ValidationError } from "../../../shared/errors/app-error.js";
import { validatedHandler } from "../../../http/middleware/validate.js";
import type { ModuleContext } from "../../module-context.js";
import { inventoryPermissions } from "../inventory-permissions.js";
import type { InventoryService } from "../application/ports.js";
import type { InventoryAuditRecorder } from "../contracts/events.js";
import { RecordingInventoryAuditRecorder } from "../infrastructure/memory/integration-fakes.js";
import {
  createProductBody,
  createLocationBody,
  createSupplierBody,
  createSupplyOrderBody,
  cancelOrderBody,
  deliveryBody,
  eanParams,
  locationParams,
  orderListQuery,
  orderParams,
  pricingBody,
  productIdParams,
  productListQuery,
  productLocationParams,
  productSupplierBody,
  productSupplierParams,
  receiptListQuery,
  receiptParams,
  reorderLevelBody,
  supplierParams,
  supplierQuery,
  stockAdjustmentBody,
  updateLocationBody,
  updateProductBody,
  updateSupplierBody,
} from "./validation.js";

export function createInventoryRoutes(
  context: ModuleContext,
  service: InventoryService,
  auditRecorder: InventoryAuditRecorder = new RecordingInventoryAuditRecorder(),
): Router {
  const router = Router();
  router.use((request, response, next) => {
    response.once("finish", () => {
      const actor = request.auth;
      if (!actor || !["POST", "PUT", "PATCH", "DELETE"].includes(request.method) || response.statusCode < 200 || response.statusCode >= 300) return;
      if (response.getHeader("Idempotency-Replayed") === "true") return;
      const resourcePath = request.path;
      const parts = resourcePath.split("/").filter(Boolean);
      const resourceType = parts[0] === "products" && parts.length > 2 ? parts[2] ?? "product" : parts[0] ?? "inventory";
      const params = request.params as Record<string, string>;
      const location = response.getHeader("Location");
      const resourceId = params.productId ?? params.locationId ?? params.supplierId ?? params.orderId ?? params.receiptId
        ?? (typeof location === "string" ? location.split("/").at(-1) : undefined)
        ?? request.requestId;
      void auditRecorder.record({
        eventId: randomUUID(),
        schemaVersion: 1,
        actorEmployeeId: actor.employeeId ?? actor.userId,
        action: `${request.method.toLowerCase()} ${resourceType}`,
        resourceType,
        resourceId,
        occurredAt: new Date().toISOString(),
        requestId: request.requestId,
        summary: { method: request.method, path: resourcePath, statusCode: response.statusCode },
      }).catch(() => {
        context.logger.error({ requestId: request.requestId, action: "inventory_audit_record" }, "Inventory audit recording failed");
      });
    });
    next();
  });
  const productRead = [context.authenticate, context.requirePermissions([inventoryPermissions.productsRead])];
  const productManage = [context.authenticate, context.requirePermissions([inventoryPermissions.productsManage])];
  const pricingManage = [context.authenticate, context.requirePermissions([inventoryPermissions.pricesManage])];
  const stockRead = [context.authenticate, context.requirePermissions([inventoryPermissions.stockRead])];
  const stockAdjust = [context.authenticate, context.requirePermissions([inventoryPermissions.stockAdjust])];
  const reorderRead = [context.authenticate, context.requirePermissions([inventoryPermissions.reorderRead])];
  const supplierRead = [context.authenticate, context.requirePermissions([inventoryPermissions.suppliersRead])];
  const supplierManage = [context.authenticate, context.requirePermissions([inventoryPermissions.suppliersManage])];
  const ordersManage = [context.authenticate, context.requirePermissions([inventoryPermissions.ordersManage])];
  const receivingProcess = [context.authenticate, context.requirePermissions([inventoryPermissions.receivingProcess])];
  const receiptsRead = [context.authenticate, context.requirePermissions([inventoryPermissions.receiptsRead])];

  router.post("/products", ...productManage, validatedHandler({ body: createProductBody }, async (_request, response, { body }) => {
    const product = await service.createProduct(body);
    response.location(`/api/inventory/products/${encodeURIComponent(product.id)}`).status(201).json({ data: { product } });
  }));

  router.get("/products", ...productRead, validatedHandler({ query: productListQuery }, async (_request, response, { query }) => {
    const allItems = await service.listProducts(query);
    const items = allItems.slice(query.cursor, query.cursor + query.limit);
    const nextCursor = query.cursor + items.length < allItems.length ? String(query.cursor + items.length) : null;
    response.json({ data: { items }, meta: { nextCursor } });
  }));

  router.get("/products/by-ean/:ean", ...productRead, validatedHandler({ params: eanParams }, async (_request, response, { params }) => {
    const product = await service.getProductByEan(params.ean);
    response.json({ data: { product } });
  }));

  router.get("/products/:productId", ...productRead, validatedHandler({ params: productIdParams }, async (_request, response, { params }) => {
    const product = await service.getProduct(params.productId);
    response.json({ data: { product } });
  }));

  router.patch("/products/:productId", ...productManage, validatedHandler(
    { params: productIdParams, body: updateProductBody },
    async (_request, response, { params, body }) => {
      const product = await service.updateProduct(params.productId, body);
      response.json({ data: { product } });
    },
  ));

  router.put("/products/:productId/pricing", ...pricingManage, validatedHandler(
    { params: productIdParams, body: pricingBody },
    async (_request, response, { params, body }) => {
      const product = await service.updatePricing(params.productId, body);
      response.json({ data: { pricing: product.pricing } });
    },
  ));

  router.get("/products/:productId/stock", ...stockRead, validatedHandler({ params: productIdParams }, async (_request, response, { params }) => {
    const product = await service.getProduct(params.productId);
    const heldQuantity = await service.getHeldQuantity(product.id);
    response.json({ data: { productId: product.id, quantity: product.stockQuantity, heldQuantity, unit: "each", asOf: product.updatedAt } });
  }));

  router.post("/products/:productId/stock-adjustments", ...stockAdjust, validatedHandler(
    { params: productIdParams, body: stockAdjustmentBody },
    async (request, response, { params, body }) => {
      const key = request.get("Idempotency-Key");
      if (!key?.trim() || key.length > 200) {
        throw new ValidationError([{ field: "Idempotency-Key", issue: "Header is required and must not exceed 200 characters." }]);
      }
      const employeeId = request.auth?.employeeId;
      if (!employeeId) throw new AuthenticationError();
      const result = await service.adjustStock({ ...body, productId: params.productId, employeeId, idempotencyKey: key.trim() });
      if (result.replayed) response.setHeader("Idempotency-Replayed", "true");
      response.status(result.replayed ? 200 : 201).json({ data: result });
    },
  ));

  router.put("/products/:productId/reorder-level", ...productManage, validatedHandler(
    { params: productIdParams, body: reorderLevelBody },
    async (_request, response, { params, body }) => {
      const product = await service.setReorderLevel(params.productId, body.minimumQuantity);
      response.json({ data: { productId: product.id, minimumQuantity: product.reorderLevel, unit: "each" } });
    },
  ));

  router.get("/reorder-items", ...reorderRead, async (_request, response, next) => {
    try {
      response.json({ data: { items: await service.listReorderItems() } });
    } catch (error) {
      next(error);
    }
  });

  router.get("/locations", ...productRead, async (_request, response, next) => {
    try { response.json({ data: { items: await service.listLocations() } }); } catch (error) { next(error); }
  });
  router.post("/locations", ...productManage, validatedHandler({ body: createLocationBody }, async (_request, response, { body }) => {
    const location = await service.createLocation(body);
    response.location(`/api/inventory/locations/${encodeURIComponent(location.id)}`).status(201).json({ data: { location } });
  }));
  router.patch("/locations/:locationId", ...productManage, validatedHandler(
    { params: locationParams, body: updateLocationBody },
    async (_request, response, { params, body }) => {
      response.json({ data: { location: await service.updateLocation(params.locationId, body) } });
    },
  ));
  router.put("/products/:productId/locations/:locationId", ...productManage, validatedHandler(
    { params: productLocationParams },
    async (_request, response, { params }) => {
      const location = await service.assignProductLocation(params.productId, params.locationId);
      response.json({ data: { productId: params.productId, location } });
    },
  ));
  router.delete("/products/:productId/locations/:locationId", ...productManage, validatedHandler(
    { params: productLocationParams },
    async (_request, response, { params }) => {
      await service.removeProductLocation(params.productId, params.locationId);
      response.status(204).end();
    },
  ));

  router.get("/suppliers", ...supplierRead, validatedHandler({ query: supplierQuery }, async (_request, response, { query }) => {
    response.json({ data: { items: await service.listSuppliers(query.query) } });
  }));
  router.post("/suppliers", ...supplierManage, validatedHandler({ body: createSupplierBody }, async (_request, response, { body }) => {
    const supplier = await service.createSupplier(body);
    response.location(`/api/inventory/suppliers/${encodeURIComponent(supplier.id)}`).status(201).json({ data: { supplier } });
  }));
  router.get("/suppliers/:supplierId", ...supplierRead, validatedHandler({ params: supplierParams }, async (_request, response, { params }) => {
    const [supplier, products] = await Promise.all([service.getSupplier(params.supplierId), service.listSupplierProducts(params.supplierId)]);
    response.json({ data: { supplier, products } });
  }));
  router.patch("/suppliers/:supplierId", ...supplierManage, validatedHandler(
    { params: supplierParams, body: updateSupplierBody },
    async (_request, response, { params, body }) => {
      response.json({ data: { supplier: await service.updateSupplier(params.supplierId, body) } });
    },
  ));
  router.get("/suppliers/:supplierId/products", ...supplierRead, validatedHandler(
    { params: supplierParams },
    async (_request, response, { params }) => {
      response.json({ data: { items: await service.listSupplierProducts(params.supplierId) } });
    },
  ));
  router.put("/products/:productId/suppliers/:supplierId", ...supplierManage, validatedHandler(
    { params: productSupplierParams, body: productSupplierBody },
    async (_request, response, { params, body }) => {
      response.json({ data: { association: await service.assignProductSupplier(params.productId, params.supplierId, body.supplierProductCode) } });
    },
  ));
  router.get("/products/:productId/suppliers", ...productRead, validatedHandler(
    { params: productIdParams },
    async (_request, response, { params }) => {
      response.json({ data: { items: await service.listProductSuppliers(params.productId) } });
    },
  ));

  router.post("/supply-orders", ...ordersManage, validatedHandler({ body: createSupplyOrderBody }, async (request, response, { body }) => {
    const employeeId = request.auth?.employeeId;
    if (!employeeId) throw new AuthenticationError();
    const order = await service.createSupplyOrder({ ...body, createdByEmployeeId: employeeId });
    response.location(`/api/inventory/supply-orders/${encodeURIComponent(order.id)}`).status(201).json({ data: { order } });
  }));
  router.get("/supply-orders", ...ordersManage, validatedHandler({ query: orderListQuery }, async (_request, response, { query }) => {
    response.json({ data: { items: await service.listSupplyOrders(query) } });
  }));
  router.get("/supply-orders/:orderId", ...ordersManage, validatedHandler({ params: orderParams }, async (_request, response, { params }) => {
    response.json({ data: { order: await service.getSupplyOrder(params.orderId) } });
  }));
  router.post("/supply-orders/:orderId/submit", ...ordersManage, validatedHandler({ params: orderParams }, async (_request, response, { params }) => {
    response.json({ data: { order: await service.submitSupplyOrder(params.orderId) } });
  }));
  router.post("/supply-orders/:orderId/cancel", ...ordersManage, validatedHandler(
    { params: orderParams, body: cancelOrderBody },
    async (_request, response, { params, body }) => {
      response.json({ data: { order: await service.cancelSupplyOrder(params.orderId, body.reason) } });
    },
  ));

  router.post("/deliveries/receipts", ...receivingProcess, validatedHandler({ body: deliveryBody }, async (request, response, { body }) => {
    const idempotencyKey = request.get("Idempotency-Key");
    if (!idempotencyKey?.trim() || idempotencyKey.length > 200) {
      throw new ValidationError([{ field: "Idempotency-Key", issue: "Header is required and must not exceed 200 characters." }]);
    }
    const employeeId = request.auth?.employeeId;
    if (!employeeId) throw new AuthenticationError();
    const result = await service.receiveDelivery({ ...body, receivedByEmployeeId: employeeId, idempotencyKey: idempotencyKey.trim() });
    if (result.replayed) response.setHeader("Idempotency-Replayed", "true");
    response.status(result.replayed ? 200 : 201).json({ data: result });
  }));
  router.get("/delivery-receipts", ...receiptsRead, async (_request, response, next) => {
    try { response.json({ data: { items: await service.listDeliveryReceipts() } }); } catch (error) { next(error); }
  });
  router.get("/receipts", ...receiptsRead, validatedHandler({ query: receiptListQuery }, async (_request, response, { query }) => {
    const allItems = await service.listWarehouseReceipts(query);
    const items = allItems.slice(query.cursor, query.cursor + query.limit);
    const nextCursor = query.cursor + items.length < allItems.length ? String(query.cursor + items.length) : null;
    response.json({ data: { items }, meta: { nextCursor } });
  }));
  router.get("/receipts/:receiptType/:receiptId", ...receiptsRead, validatedHandler(
    { params: receiptParams },
    async (_request, response, { params }) => {
      response.json({ data: { receipt: await service.getWarehouseReceipt(params.receiptType, params.receiptId) } });
    },
  ));
  router.get("/products/:productId/stock-movements", ...stockRead, validatedHandler(
    { params: productIdParams },
    async (_request, response, { params }) => {
      response.json({ data: { items: await service.listStockMovements(params.productId) } });
    },
  ));

  return router;
}

