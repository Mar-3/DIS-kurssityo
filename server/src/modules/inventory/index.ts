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
  const catalogOutboxDispatcher = new CatalogOutboxDispatcher(catalogOutbox, catalogPublisher);
  // The PostgreSQL repository writes the outbox row in the same transaction as the
  // product change. The memory repository cannot, so the event is enqueued after the write.
  const transactionalOutbox = "writesCatalogOutbox" in repository && repository.writesCatalogOutbox === true;
  const queueCatalogEvent = {
    async publish(event: import("./contracts/events.js").CatalogProductChangedEvent) {
      if (!transactionalOutbox) {
        await catalogOutbox.enqueue(event, new Date().toISOString());
        await catalogOutboxDispatcher.dispatchBatch(1);
        return;
      }
      // The change is already committed with its outbox row; a failed dispatch is retried by the background worker.
      await catalogOutboxDispatcher.dispatchBatch(10).catch(() => undefined);
    },
  };
  const service = new DefaultInventoryService(repository, undefined, undefined, salesReceiptReader, queueCatalogEvent);
  const router = Router();
  router.use(createInventoryRoutes(context, service, auditRecorder));
  return {
    router,
    repository,
    saleCompletedConsumer: new SaleCompletedConsumer(repository),
    catalogPublisher,
    auditRecorder,
    catalogOutbox,
    catalogOutboxDispatcher,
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
export { PostgresInventoryRepository } from "./infrastructure/postgres/inventory.repository.js";
export { PostgresCatalogOutbox } from "./infrastructure/postgres/catalog-outbox.js";
export type * from "./contracts/events.js";
export type * from "./contracts/outbox.js";
export type * from "./domain/models.js";
export type * from "./application/ports.js";
