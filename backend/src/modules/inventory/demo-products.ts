import type { InventoryRepository } from "./application/ports.js";
import type { Product } from "./domain/models.js";
import { calculatePricing } from "./domain/pricing.js";
import { sampleProducts } from "../sales/infrastructure/memory/fixtures.js";

const departments = [
  { name: "Produce", items: ["Apples", "Bananas", "Avocados", "Carrots", "Tomatoes", "Potatoes", "Cucumbers", "Lemons", "Spinach", "Onions"] },
  { name: "Bakery", items: ["Sourdough loaf", "Rye bread", "Croissants", "Bagels", "Wholegrain rolls", "Ciabatta", "Oat cookies", "Cinnamon buns", "Pita bread", "Muffins"] },
  { name: "Dairy", items: ["Whole milk", "Oat drink", "Greek yogurt", "Cheddar cheese", "Butter", "Free range eggs", "Cream cheese", "Cottage cheese", "Kefir", "Mozzarella"] },
  { name: "Pantry", items: ["Pasta", "Jasmine rice", "Chickpeas", "Tomato passata", "Olive oil", "Peanut butter", "Rolled oats", "Black beans", "Coconut milk", "Basmati rice"] },
  { name: "Snacks", items: ["Dark chocolate", "Potato crisps", "Mixed nuts", "Rice crackers", "Fruit bars", "Popcorn", "Pretzels", "Trail mix", "Oat biscuits", "Gummy sweets"] },
  { name: "Beverages", items: ["Sparkling water", "Orange juice", "Cold brew coffee", "Green tea", "Apple juice", "Ginger ale", "Mineral water", "Lemonade", "Cocoa drink", "Herbal tea"] },
  { name: "Frozen", items: ["Garden peas", "Blueberries", "Pizza", "Vanilla ice cream", "Mixed vegetables", "Fish fillets", "Mango chunks", "Spinach", "Berry mix", "Dumplings"] },
  { name: "Household", items: ["Dish soap", "Laundry detergent", "Paper towels", "Bin bags", "All purpose cleaner", "Sponges", "Toilet paper", "Baking paper", "Hand soap", "Food storage bags"] },
  { name: "Personal care", items: ["Shampoo", "Toothpaste", "Hand cream", "Body wash", "Deodorant", "Toothbrush", "Lip balm", "Face tissues", "Conditioner", "Sunscreen"] },
  { name: "Baby and pets", items: ["Baby wipes", "Diapers", "Baby food", "Cat food", "Dog treats", "Kitten litter", "Puppy food", "Baby cereal", "Pet shampoo", "Training pads"] },
];
const sizes = ["250 g", "500 g", "1 kg", "1 L"];
const brands = ["North Market", "Everyday", "Green Valley", "Pantry Co."];

function ean13(value: number): string {
  const body = String(200_000_000_000 + value).padStart(12, "0");
  let sum = 0;
  for (let index = 0; index < body.length; index += 1) sum += Number(body[index]) * (index % 2 === 0 ? 1 : 3);
  return `${body}${(10 - (sum % 10)) % 10}`;
}

/** Stable, varied development catalog. First four entries preserve existing demo EANs. */
export function createDemoProducts(updatedAt = "2026-01-01T00:00:00.000Z"): Product[] {
  const products: Product[] = sampleProducts.map((product) => ({
    id: product.productId,
    name: product.name,
    ean: product.ean,
    active: product.active,
    pricing: calculatePricing(Math.floor(product.unitPriceMinor * 0.6), product.unitPriceMinor, product.currency, updatedAt),
    stockQuantity: product.active ? 100 : 0,
    reorderLevel: 20,
    locationIds: [],
    createdAt: updatedAt,
    updatedAt,
    version: 1,
  }));

  for (let index = products.length; index < 400; index += 1) {
    const department = departments[Math.floor(index / 40)]!;
    const item = department.items[index % department.items.length]!;
    const variant = Math.floor(index / 10) % 4;
    const unitPriceMinor = 99 + ((index * 173) % 4_900);
    const active = index % 17 !== 0;
    const stockQuantity = index % 23 === 0 ? 0 : (index * 29) % 180;
    products.push({
      id: `demo-product-${index + 1}`,
      name: `${brands[variant]} ${item} ${sizes[(index + variant) % sizes.length]}`,
      ean: ean13(index + 1),
      active,
      pricing: calculatePricing(Math.floor(unitPriceMinor * 0.62), unitPriceMinor, "EUR", updatedAt),
      stockQuantity: active ? stockQuantity : 0,
      reorderLevel: index % 5 === 0 ? null : 12 + (index % 24),
      locationIds: [],
      createdAt: updatedAt,
      updatedAt,
      version: 1,
    });
  }
  return products;
}

/**
 * Adds the demo catalog to an empty Inventory, or finishes adding it if an earlier run was
 * interrupted. Does nothing once Inventory holds any other product. Returns how many were added.
 */
export async function ensureDemoProducts(repository: InventoryRepository, products: readonly Product[]): Promise<number> {
  const existing = new Set((await repository.listProducts({})).map((product) => product.ean));
  const demo = new Set(products.map((product) => product.ean));
  if ([...existing].some((ean) => !demo.has(ean))) return 0;
  const missing = products.filter((product) => !existing.has(product.ean));
  for (const product of missing) await repository.createProduct(product);
  return missing.length;
}
