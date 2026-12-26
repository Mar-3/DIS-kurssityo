import { DependencyUnavailableError } from "../../../shared/errors/app-error.js";
import { ProductNotFoundError } from "../domain/errors.js";
import { assertValidEan } from "../domain/ean.js";
import { assertValidPrice } from "../domain/money.js";
import type { Product } from "../domain/models.js";
import type { ProductCatalogRepository } from "./ports.js";

export class ProductLookupService {
  /** `source` is the catalog's owner; the local catalog is a copy of it that can lag or stop updating. */
  constructor(
    private readonly catalog: ProductCatalogRepository,
    private readonly source?: Pick<ProductCatalogRepository, "findByEan">,
  ) {}

  async findByEan(ean: string): Promise<Product> {
    return this.findIn(this.catalog, ean);
  }

  /**
   * The product as its owner has it now, for deciding what to charge. If the owner is unreachable
   * the local copy is used, so that sales can continue while Inventory is down.
   */
  async findCurrentByEan(ean: string): Promise<Product> {
    if (!this.source) return this.findByEan(ean);
    try {
      return await this.findIn(this.source, ean);
    } catch (error) {
      if (error instanceof DependencyUnavailableError) return this.findByEan(ean);
      throw error;
    }
  }

  private async findIn(catalog: Pick<ProductCatalogRepository, "findByEan">, ean: string): Promise<Product> {
    assertValidEan(ean);
    const product = await catalog.findByEan(ean);
    if (!product) throw new ProductNotFoundError(ean);
    assertValidPrice(product.unitPriceMinor);
    return { ...product };
  }
}
