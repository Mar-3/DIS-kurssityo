import type { InventoryRepository } from "./application/ports.js";
import type { Product, Supplier } from "./domain/models.js";

const LEGACY_SUPPLIER_REFERENCE = "DEMO-SUPPLIER-1";
const DEMO_SUPPLIERS = [
  { reference: "DEMO-SUPPLIER-NORTH-MARKET", name: "North Market Wholesale" },
  { reference: "DEMO-SUPPLIER-EVERYDAY", name: "Everyday Grocery Supply" },
  { reference: "DEMO-SUPPLIER-GREEN-VALLEY", name: "Green Valley Farms" },
] as const;

function supplierForProduct(product: Product, index: number): number {
  if (product.name.startsWith("North Market ")) return 0;
  if (product.name.startsWith("Everyday ") || product.name.startsWith("Pantry Co. ")) return 1;
  if (product.name.startsWith("Green Valley ")) return 2;
  // The four original sample products have no demo brand prefix. Spread them
  // across the same three suppliers in a stable way.
  return index % DEMO_SUPPLIERS.length;
}

/** Ensure the development catalog products are linked to their demo suppliers. */
export async function ensureDemoProductSuppliers(
  repository: InventoryRepository,
  products: readonly Product[],
  timestamp = new Date().toISOString(),
): Promise<void> {
  const existingSuppliers = await repository.listSuppliers();
  const suppliers: Supplier[] = [];

  for (const [index, definition] of DEMO_SUPPLIERS.entries()) {
    let supplier = existingSuppliers.find((candidate) => candidate.externalReference === definition.reference);
    if (!supplier && index === 0) {
      // Upgrade the single-supplier demo setup created by earlier versions.
      supplier = existingSuppliers.find((candidate) => candidate.externalReference === LEGACY_SUPPLIER_REFERENCE);
      if (supplier) {
        supplier = (await repository.updateSupplier(supplier.id, {
          name: definition.name,
          contact: "Demo supplier account",
          email: "orders@north-market.example",
          active: true,
        }, timestamp)) ?? supplier;
      }
    }
    if (!supplier) {
      supplier = await repository.createSupplier({
        id: `demo-supplier-${index + 1}`,
        name: definition.name,
        externalReference: definition.reference,
        contact: "Demo supplier account",
        email: index === 0 ? "orders@north-market.example" : index === 1 ? "orders@everyday-grocery.example" : "orders@green-valley.example",
        active: true,
        createdAt: timestamp,
        updatedAt: timestamp,
      });
    }
    suppliers.push(supplier);
  }

  const demoSupplierIds = new Set(suppliers.map((supplier) => supplier.id));
  for (const [index, product] of products.entries()) {
    // PostgreSQL assigns its own numeric product IDs, so the stable demo EAN is
    // the key shared by both repository implementations.
    const existing = await repository.findProductByEan(product.ean);
    if (!existing) continue;
    const targetSupplier = suppliers[supplierForProduct(product, index)]!;
    const linkedSuppliers = await repository.listProductSuppliers(existing.id);
    for (const linked of linkedSuppliers) {
      if (demoSupplierIds.has(linked.id) && linked.id !== targetSupplier.id) {
        await repository.disassociateProductSupplier(existing.id, linked.id);
      }
    }
    if (!linkedSuppliers.some((linked) => linked.id === targetSupplier.id)) {
      await repository.associateProductSupplier({
        productId: existing.id,
        supplierId: targetSupplier.id,
        supplierProductCode: `DEMO-${product.ean}`,
        createdAt: timestamp,
      });
    }
  }
}
