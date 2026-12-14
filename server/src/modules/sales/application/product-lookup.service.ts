import { ProductNotFoundError } from "../domain/errors.js";
import { assertValidEan } from "../domain/ean.js";
import { assertValidPrice } from "../domain/money.js";
import type { Product } from "../domain/models.js";
import type { ProductCatalogRepository } from "./ports.js";

export class ProductLookupService {
  constructor(private readonly catalog: ProductCatalogRepository) {}

  async findByEan(ean: string): Promise<Product> {
    assertValidEan(ean);
    const product = await this.catalog.findByEan(ean);
    if (!product) throw new ProductNotFoundError(ean);
    assertValidPrice(product.unitPriceMinor);
    return { ...product };
  }
}
