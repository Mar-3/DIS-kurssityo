import assert from "node:assert/strict";
import test from "node:test";
import { ensureDemoProductLocations } from "../src/modules/inventory/demo-locations.js";
import { createDemoProducts, ensureDemoProducts } from "../src/modules/inventory/demo-products.js";
import { ensureDemoProductSuppliers } from "../src/modules/inventory/demo-supplier.js";
import { ensureDemoTransactions } from "../src/modules/inventory/demo-transactions.js";
import { InMemoryInventoryRepository } from "../src/modules/inventory/infrastructure/memory/inventory.repository.js";
import { createSalesModule } from "../src/modules/sales/composition.js";
import {
  MemoryOrderRepository, MemoryOutboxRepository, MemoryPaymentRepository, MemoryProductCatalogRepository, MemoryReceiptRepository,
} from "../src/modules/sales/infrastructure/memory/memory-repositories.js";

/** Counts calls to the listed write methods across all storage and fails the Nth one. */
class Interruption {
  private calls = 0;
  constructor(private readonly at: number) {}

  wrap<T extends object>(target: T): T {
    return new Proxy(target, {
      get: (object, name) => {
        const value = Reflect.get(object, name, object) as unknown;
        if (typeof value !== "function") return value;
        const write = /^(create|save|append|submit|receive|cancel|associate|update)/.test(String(name));
        return (...args: unknown[]) => {
          if (write && ++this.calls === this.at) throw new Error("interrupted");
          return value.apply(object, args) as unknown;
        };
      },
    });
  }
}

const products = createDemoProducts().slice(0, 40);

function storage() {
  return {
    inventory: new InMemoryInventoryRepository(),
    orders: new MemoryOrderRepository(),
    payments: new MemoryPaymentRepository(),
    receipts: new MemoryReceiptRepository(),
    outbox: new MemoryOutboxRepository(),
  };
}

/** One API start: carts are new each time, everything else is stored. */
async function start(stored: ReturnType<typeof storage>, stopAt = Infinity) {
  const interruption = new Interruption(stopAt);
  const inventory = interruption.wrap(stored.inventory);
  await ensureDemoProducts(inventory, products);
  await ensureDemoProductSuppliers(inventory, products);
  await ensureDemoProductLocations(inventory, products);
  const catalog = await inventory.listProducts({});
  const sales = createSalesModule({
    productCatalog: new MemoryProductCatalogRepository(catalog.map((product) => ({
      productId: product.id, ean: product.ean, name: product.name, active: product.active,
      unitPriceMinor: product.pricing.salePriceMinor, currency: product.pricing.currency,
    }))),
    orderRepository: interruption.wrap(stored.orders),
    paymentRepository: interruption.wrap(stored.payments),
    receiptRepository: interruption.wrap(stored.receipts),
    outboxRepository: interruption.wrap(stored.outbox),
  });
  await ensureDemoTransactions(inventory, sales, catalog);
}

test("a demo seed interrupted at any write is completed by the next start", async () => {
  let interruptions = 0;
  for (let stopAt = 1; ; stopAt += 1) {
    const stored = storage();
    const interrupted = await start(stored, stopAt).then(() => false, (error: Error) => {
      assert.equal(error.message, "interrupted");
      return true;
    });
    if (!interrupted) break;
    interruptions += 1;
    await start(stored);
    assert.equal((await stored.inventory.listProducts({})).length, products.length, `stopped at write ${stopAt}`);
    const statuses = (await stored.inventory.listSupplyOrders({})).map((order) => order.status).sort();
    assert.deepEqual(statuses, ["cancelled", "draft", "partially_received", "received", "submitted"], `stopped at write ${stopAt}`);
    assert.equal((await stored.receipts.list()).length, 2, `stopped at write ${stopAt}`);
  }
  assert.ok(interruptions > 100);
});

test("the demo catalog is not added to an Inventory with other products", async () => {
  const { inventory } = storage();
  const [first, ...rest] = products;
  await inventory.createProduct(first!);
  assert.equal(await ensureDemoProducts(inventory, rest), 0);
  assert.equal((await inventory.listProducts({})).length, 1);
});
