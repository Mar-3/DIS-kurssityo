import { definePermission } from "../../shared/authorization/permissions.js";

export const salesPermissions = {
  productRead: definePermission("sales.catalog.read"),
  cartManage: definePermission("sales.carts.manage"),
  orderCreate: definePermission("sales.orders.create"),
  orderRead: definePermission("sales.orders.read"),
  cashPaymentConfirm: definePermission("sales.payments.cash.confirm"),
  cardPaymentInitiate: definePermission("sales.payments.card.initiate"),
  receiptRead: definePermission("sales.receipts.read"),
} as const;
