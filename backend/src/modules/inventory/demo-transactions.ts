import type { InventoryRepository } from "./application/ports.js";
import { DefaultInventoryService } from "./application/inventory.service.js";
import type { Product } from "./domain/models.js";
import type { createSalesModule } from "../sales/composition.js";

type DemoSalesRuntime = ReturnType<typeof createSalesModule>;

const DEMO_ORDER_SCENARIOS = ["draft", "submitted", "partial", "received", "cancelled"] as const;

/** Seed browseable purchasing and checkout history without duplicating it on API restarts. */
export async function ensureDemoTransactions(
  repository: InventoryRepository,
  sales: DemoSalesRuntime,
  products: readonly Product[],
  timestamp = new Date().toISOString(),
): Promise<void> {
  const inventory = new DefaultInventoryService(repository);
  const existingOrders = await repository.listSupplyOrders({});

  for (const [index, scenario] of DEMO_ORDER_SCENARIOS.entries()) {
    const marker = `DEMO-SEED:${scenario}`;
    if (existingOrders.some((order) => order.note?.includes(marker))) continue;

    const product = await chooseProduct(repository, products, index * 17);
    const supplier = (await repository.listProductSuppliers(product.id))[0];
    if (!supplier) continue;
    const orderedQuantity = scenario === "partial" ? 8 : scenario === "received" ? 6 : 5;
    const expectedAt = new Date(Date.parse(timestamp) + (index + 2) * 86_400_000).toISOString();
    let order = await inventory.createSupplyOrder({
      supplierId: supplier.id,
      items: [{ productId: product.id, orderedQuantity }],
      createdByEmployeeId: "3",
      expectedAt,
      note: `${marker} · ${scenario === "partial" ? "part of the order has arrived" : scenario === "received" ? "delivery completed" : `${scenario} demo order`}`,
    });

    if (scenario === "submitted" || scenario === "partial" || scenario === "received") {
      order = await inventory.submitSupplyOrder(order.id);
    }
    if (scenario === "partial" || scenario === "received") {
      const receivedQuantity = scenario === "partial" ? 3 : orderedQuantity;
      await inventory.receiveDelivery({
        supplierId: supplier.id,
        supplyOrderId: order.id,
        supplierDeliveryReference: `DEMO-${scenario.toUpperCase()}-${product.ean}`,
        idempotencyKey: `demo-seed-delivery-${scenario}-${product.ean}`,
        items: [{ ean: product.ean, quantity: receivedQuantity }],
        receivedByEmployeeId: "3",
        note: `${marker} sample supplier delivery`,
      });
    }
    if (scenario === "cancelled") {
      await inventory.cancelSupplyOrder(order.id, "Demo example of a cancelled order");
    }
  }

  const existingSales = await sales.receiptRepository.list?.() ?? [];
  await seedSale(sales, products, existingSales, "demo-customer-cash", "cash", 4);
  await seedSale(sales, products, existingSales, "demo-customer-card", "card", 22);
}

async function seedSale(
  sales: DemoSalesRuntime,
  products: readonly Product[],
  existingReceipts: readonly { readonly customerId: string }[],
  customerId: string,
  method: "cash" | "card",
  productOffset: number,
): Promise<void> {
  if (existingReceipts.some((receipt) => receipt.customerId === customerId)) return;
  const product = products.slice(productOffset).find((candidate) => candidate.active && candidate.stockQuantity >= 2)
    ?? products.find((candidate) => candidate.active && candidate.stockQuantity >= 2);
  if (!product) return;

  const employeeId = "employee-4";
  const cart = await sales.carts.create(customerId);
  await sales.carts.addItem(cart.id, product.ean, 2);
  const order = await sales.checkout.checkout({
    cartId: cart.id,
    customerId,
    employeeId,
    idempotencyKey: `demo-seed-order-${method}`,
  });
  if (method === "cash") {
    await sales.payments.confirmCash(order.id, order.totalMinor + 500, `demo-seed-payment-cash`);
    return;
  }
  const payment = await sales.payments.beginCard(order.id, "demo-seed-payment-card");
  await sales.payments.applyCardOutcome(payment.id, "succeeded");
}

async function chooseProduct(repository: InventoryRepository, products: readonly Product[], offset: number): Promise<Product> {
  for (let distance = 0; distance < products.length; distance += 1) {
    const candidate = products[(offset + distance) % products.length]!;
    if (!candidate.active) continue;
    const stored = await repository.findProductByEan(candidate.ean);
    if (stored) return stored;
  }
  throw new Error("The demo catalog has no active products for transaction seeding.");
}
