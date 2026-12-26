import { loadConfig } from "../src/config/env.js";
import { PostgresDatabase } from "../src/shared/database/postgres.js";
import { PostgresInventoryRepository } from "../src/modules/inventory/infrastructure/postgres/inventory.repository.js";
import { createDemoProducts } from "../src/modules/inventory/demo-products.js";
import { ensureDemoProductSuppliers } from "../src/modules/inventory/demo-supplier.js";
import { ensureDemoProductLocations } from "../src/modules/inventory/demo-locations.js";

if (process.env.NODE_ENV === "production") throw new Error("Demo data cannot be seeded in production.");
const config = loadConfig();
const inventoryConfig = config.databases.inventory;
if (!inventoryConfig) throw new Error("Set INVENTORY_DATABASE_URL (or INVENTORY_DB_* settings) before seeding.");

const database = new PostgresDatabase(inventoryConfig, "bean-counter-demo-seed");
try {
  await database.checkHealth();
  const repository = new PostgresInventoryRepository(database);
  const existing = await repository.listProducts({});
  if (existing.length > 0) throw new Error(`Inventory already contains ${existing.length} products; refusing to add duplicate demo data.`);
  const products = createDemoProducts(new Date().toISOString());
  for (const product of products) await repository.createProduct(product);
  await ensureDemoProductSuppliers(repository, products);
  await ensureDemoProductLocations(repository, products);
  console.log(`Seeded ${products.length} deterministic demo products with three suppliers and six storage locations.`);
} finally {
  await database.close();
}
