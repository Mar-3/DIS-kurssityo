import { definePermission } from "../../shared/authorization/permissions.js";

export const inventoryPermissions = {
  productsRead: definePermission("inventory.products.read"),
  productsManage: definePermission("inventory.products.manage"),
  pricesManage: definePermission("inventory.prices.manage"),
  stockRead: definePermission("inventory.stock.read"),
  stockAdjust: definePermission("inventory.stock.adjust"),
  reorderRead: definePermission("inventory.reorder.read"),
  suppliersRead: definePermission("inventory.suppliers.read"),
  suppliersManage: definePermission("inventory.suppliers.manage"),
  ordersManage: definePermission("inventory.orders.manage"),
  receivingProcess: definePermission("inventory.receiving.process"),
  receiptsRead: definePermission("inventory.receipts.read"),
} as const;
