import { Router } from "express";
import type { ModuleContext } from "../module-context.js";
import type { InventoryRepository } from "./application/ports.js";
import { DefaultInventoryService } from "./application/inventory.service.js";
import { SaleCompletedConsumer } from "./application/sale-completed.consumer.js";
import { CatalogOutboxDispatcher } from "./application/catalog-outbox.dispatcher.js";
import { InMemoryInventoryRepository } from "./infrastructure/memory/inventory.repository.js";
import { InMemoryInventoryOutbox } from "./infrastructure/memory/inventory-outbox.js";
import {
  EmptySalesReceiptReader,
  RecordingCatalogPublisher,
  RecordingInventoryAuditRecorder,
} from "./infrastructure/memory/integration-fakes.js";
import { createInventoryRoutes } from "./http/inventory.routes.js";
import { getCookieToken } from "../../http/sessions/cookies.js";
import { establishVerifiedSession } from "../../shared/auth/session-controller.js";
import type { CatalogChangePublisher, InventoryAuditRecorder, SalesReceiptReader } from "./contracts/events.js";
import type { InventoryOutboxRepository } from "./contracts/outbox.js";

export interface InventoryModuleOptions {
  readonly repository?: InventoryRepository;
  readonly salesReceiptReader?: SalesReceiptReader;
  readonly catalogPublisher?: CatalogChangePublisher;
  readonly auditRecorder?: InventoryAuditRecorder;
  readonly catalogOutbox?: InventoryOutboxRepository;
}

export interface InventoryModuleRuntime {
  readonly router: Router;
  readonly repository: InventoryRepository;
  readonly saleCompletedConsumer: SaleCompletedConsumer;
  readonly catalogPublisher: CatalogChangePublisher;
  readonly auditRecorder: InventoryAuditRecorder;
  readonly catalogOutbox: InventoryOutboxRepository;
  readonly catalogOutboxDispatcher: CatalogOutboxDispatcher;
}

/**
 * Creates the Inventory module router. The default repository is volatile and
 * only supports development until an Inventory-owned PostgreSQL adapter exists.
 */
export function createInventoryRouter(
  context: ModuleContext,
  repository: InventoryRepository = new InMemoryInventoryRepository(),
): Router {
  return createInventoryModule(context, { repository }).router;
}

/** Wires module ports and exposes the internal event consumer to the application layer. */
export function createInventoryModule(context: ModuleContext, options: InventoryModuleOptions = {}): InventoryModuleRuntime {
  const repository = options.repository ?? new InMemoryInventoryRepository();
  const catalogPublisher = options.catalogPublisher ?? new RecordingCatalogPublisher();
  const auditRecorder = options.auditRecorder ?? new RecordingInventoryAuditRecorder();
  const catalogOutbox = options.catalogOutbox ?? new InMemoryInventoryOutbox();
  const salesReceiptReader = options.salesReceiptReader ?? new EmptySalesReceiptReader();
  // The memory path stages publication after a memory write. A PostgreSQL
  // adapter must persist the catalog row and outbox record in one transaction.
  const queueCatalogEvent = {
    async publish(event: import("./contracts/events.js").CatalogProductChangedEvent) {
      await catalogOutbox.enqueue(event, new Date().toISOString());
    },
  };
  const service = new DefaultInventoryService(repository, undefined, undefined, salesReceiptReader, queueCatalogEvent);
  const router = Router();
  if (context.config.environment === "development" && process.env.INVENTORY_DEMO_MODE === "true") {
    router.post("/demo-session", async (request, response, next) => {
      const remoteAddress = request.socket.remoteAddress;
      if (remoteAddress !== "127.0.0.1" && remoteAddress !== "::1" && remoteAddress !== "::ffff:127.0.0.1") {
        response.status(403).json({ error: { code: "DEMO_SESSION_LOCAL_ONLY", message: "The demo session is available only from this computer." } });
        return;
      }
      try {
        await establishVerifiedSession(
          "inventory-demo-warehouse-employee",
          getCookieToken(request, context.config.session.cookieName) ?? undefined,
          response,
          context.config,
          context.sessions,
        );
        response.json({ data: { userId: "inventory-demo-warehouse-employee", mode: "development-demo" } });
      } catch (error) {
        next(error);
      }
    });
  }
  router.use(createInventoryRoutes(context, service, auditRecorder));
  return {
    router,
    repository,
    saleCompletedConsumer: new SaleCompletedConsumer(repository),
    catalogPublisher,
    auditRecorder,
    catalogOutbox,
    catalogOutboxDispatcher: new CatalogOutboxDispatcher(catalogOutbox, catalogPublisher),
  };
}

export { DefaultInventoryService } from "./application/inventory.service.js";
export { InMemoryInventoryRepository } from "./infrastructure/memory/inventory.repository.js";
export { calculatePricing } from "./domain/pricing.js";
export { isValidEan } from "./domain/ean.js";
export { inventoryPermissions } from "./inventory-permissions.js";
export { SaleCompletedConsumer } from "./application/sale-completed.consumer.js";
export { CatalogOutboxDispatcher } from "./application/catalog-outbox.dispatcher.js";
export { RecordingCatalogPublisher, RecordingInventoryAuditRecorder, EmptySalesReceiptReader } from "./infrastructure/memory/integration-fakes.js";
export { InMemoryInventoryOutbox } from "./infrastructure/memory/inventory-outbox.js";
export type * from "./contracts/events.js";
export type * from "./contracts/outbox.js";
export type * from "./domain/models.js";
export type * from "./application/ports.js";
