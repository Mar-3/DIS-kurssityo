import type { Product } from "../../domain/models.js";

export const sampleProducts: Product[] = [
  { ean: "4006381333931", name: "Organic coffee beans 250 g", unitPriceMinor: 649, currency: "EUR", active: true },
  { ean: "5901234123457", name: "Wholegrain bread", unitPriceMinor: 329, currency: "EUR", active: true },
  { ean: "96385074", name: "Sparkling water 500 ml", unitPriceMinor: 119, currency: "EUR", active: true },
  { ean: "4006381333949", name: "Seasonal product", unitPriceMinor: 499, currency: "EUR", active: false },
];
