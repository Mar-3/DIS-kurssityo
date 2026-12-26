import type { InventoryRepository } from "./application/ports.js";
import { DefaultInventoryService } from "./application/inventory.service.js";
import type { Product, SupplyOrder } from "./domain/models.js";
import type { createSalesModule } from "../sales/composition.js";
import type { CustomerOrder } from "../sales/domain/models.js";

type DemoSalesRuntime = ReturnType<typeof createSalesModule>;

const DEMO_ORDER_SCENARIOS = ["draft", "submitted", "partial", "received", "cancelled"] as const;

/**
 * Seed browseable purchasing and checkout history without duplicating it on API restarts.
 * A run that was interrupted is continued: each step is skipped if it is already done.
 */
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
    const existing = existingOrders.find((order) => order.note?.includes(marker));
    if (existing && !isUnfinished(existing, scenario)) continue;

    const orderedQuantity = scenario === "partial" ? 8 : scenario === "received" ? 6 : 5;
    // An unfinished order keeps the product it was created with.
    const product = existing
      ? await repository.findProductById(existing.items[0]!.productId)
      : await chooseProduct(repository, products, index * 17);
    const supplier = product && (await repository.listProductSuppliers(product.id)).find((candidate) => !existing || candidate.id === existing.supplierId);
    if (!product || !supplier) continue;
    const expectedAt = new Date(Date.parse(timestamp) + (index + 2) * 86_400_000).toISOString();
    let order = existing ?? await inventory.createSupplyOrder({
      supplierId: supplier.id,
      items: [{ productId: product.id, orderedQuantity }],
      createdByEmployeeId: "3",
      expectedAt,
      note: `${marker} · ${scenario === "partial" ? "part of the order has arrived" : scenario === "received" ? "delivery completed" : `${scenario} demo order`}`,
    });

    if (order.status === "draft" && (scenario === "submitted" || scenario === "partial" || scenario === "received")) {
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

/** Whether the order stopped before the state its scenario shows. Orders a user moved on are left alone. */
function isUnfinished(order: SupplyOrder, scenario: (typeof DEMO_ORDER_SCENARIOS)[number]): boolean {
  if (order.status === "draft") return scenario !== "draft";
  return order.status === "submitted" && (scenario === "partial" || scenario === "received");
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
  const employeeId = "employee-4";
  const orderKey = `demo-seed-order-${method}`;
  // After an interruption the order may exist without its payment. Its cart is gone, so a new
  // checkout with the same key would be refused; pay the existing order instead.
  const order = await sales.orderRepository.findByIdempotencyKey(employeeId, orderKey)
    ?? await checkOutDemoCart(sales, products, customerId, employeeId, orderKey, productOffset);
  if (!order) return;
  if (method === "cash") {
    await sales.payments.confirmCash(order.id, order.totalMinor + 500, `demo-seed-payment-cash`);
    return;
  }
  const payment = await sales.payments.beginCard(order.id, "demo-seed-payment-card");
  await sales.payments.applyCardOutcome(payment.id, "succeeded");
}

async function checkOutDemoCart(
  sales: DemoSalesRuntime,
  products: readonly Product[],
  customerId: string,
  employeeId: string,
  idempotencyKey: string,
  productOffset: number,
): Promise<CustomerOrder | null> {
  const product = products.slice(productOffset).find((candidate) => candidate.active && candidate.stockQuantity >= 2)
    ?? products.find((candidate) => candidate.active && candidate.stockQuantity >= 2);
  if (!product) return null;

  const cart = await sales.carts.create(customerId);
  await sales.carts.addItem(cart.id, product.ean, 2);
  return sales.checkout.checkout({ cartId: cart.id, customerId, employeeId, idempotencyKey });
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
