import type { InventoryRepository } from "./application/ports.js";
import type { Product, StorageLocation } from "./domain/models.js";

const DEMO_LOCATIONS = [
  { code: "PRODUCE", name: "Produce aisle", description: "Fresh fruit and vegetables" },
  { code: "BAKERY", name: "Bakery", description: "Bread and baked goods" },
  { code: "CHILLED", name: "Chilled goods", description: "Dairy and refrigerated products" },
  { code: "GROCERY", name: "Grocery aisles", description: "Pantry, snacks and beverages" },
  { code: "FROZEN", name: "Frozen foods", description: "Frozen products and ice cream" },
  { code: "HOUSEHOLD", name: "Household and care", description: "Household, personal care, baby and pet products" },
] as const;

function locationForProduct(product: Product, index: number): number {
  if (index < 4) {
    if (/bread/i.test(product.name)) return 1;
    return 3;
  }
  const department = Math.floor((index - 4) / 40);
  if (department === 0) return 0;
  if (department === 1) return 1;
  if (department === 2) return 2;
  if (department === 6) return 4;
  if (department >= 7) return 5;
  return 3;
}

/** Ensure the development catalog has realistic, repeatable storage locations. */
export async function ensureDemoProductLocations(
  repository: InventoryRepository,
  products: readonly Product[],
  timestamp = new Date().toISOString(),
): Promise<void> {
  const existingLocations = await repository.listLocations();
  const locations: StorageLocation[] = [];

  for (const [index, definition] of DEMO_LOCATIONS.entries()) {
    let location = existingLocations.find((candidate) => candidate.code === definition.code);
    if (!location) {
      location = await repository.createLocation({
        id: `demo-location-${index + 1}`,
        ...definition,
        active: true,
        createdAt: timestamp,
        updatedAt: timestamp,
      });
    }
    locations.push(location);
  }

  const demoLocationIds = new Set(locations.map((location) => location.id));
  for (const [index, product] of products.entries()) {
    // PostgreSQL assigns its own numeric product IDs, so the stable demo EAN is
    // the key shared by both repository implementations.
    const existing = await repository.findProductByEan(product.ean);
    if (!existing) continue;
    const targetLocation = locations[locationForProduct(product, index)]!;
    for (const locationId of existing.locationIds) {
      if (demoLocationIds.has(locationId) && locationId !== targetLocation.id) {
        await repository.disassociateProductLocation(existing.id, locationId, timestamp);
      }
    }
    if (!existing.locationIds.includes(targetLocation.id)) {
      await repository.associateProductLocation(existing.id, targetLocation.id, timestamp);
    }
  }
}
