import type { SaleCompletedEvent as SharedSaleCompletedEvent } from "../../../shared/contracts/sale-completed.js";

export type Id = string;
export type CurrencyCode = string;
export type MinorUnits = number;

export interface Product {
  productId: Id;
  ean: string;
  name: string;
  unitPriceMinor: MinorUnits;
  currency: CurrencyCode;
  active: boolean;
  catalogUpdatedAt?: string;
}

export interface CartItem {
  ean: string;
  productName: string;
  quantity: number;
  unitPriceMinor: MinorUnits;
  lineTotalMinor: MinorUnits;
}

export type CartStatus = "open" | "checked_out" | "expired";

export interface ShoppingCart {
  id: Id;
  customerId?: Id;
  status: CartStatus;
  items: CartItem[];
  currency: CurrencyCode | null;
  totalMinor: MinorUnits;
  createdAt: string;
  updatedAt: string;
  expiresAt: string;
}

export interface OrderItem {
  id: Id;
  orderId: Id;
  productId: Id;
  productEan: string;
  productName: string;
  quantity: number;
  unitPriceMinor: MinorUnits;
  lineTotalMinor: MinorUnits;
}

export type OrderStatus =
  | "pending_payment"
  | "paid"
  | "completed"
  | "cancelled"
  | "refund_pending"
  | "refunded";

export interface CustomerOrder {
  id: Id;
  cartId: Id;
  customerId: Id;
  employeeId: Id;
  status: OrderStatus;
  items: OrderItem[];
  currency: CurrencyCode;
  subtotalMinor: MinorUnits;
  totalMinor: MinorUnits;
  idempotencyKey: string;
  requestFingerprint: string;
  createdAt: string;
  paidAt?: string;
  completedAt?: string;
}

export type PaymentMethod = "cash" | "card";
export type PaymentStatus =
  | "pending"
  | "processing"
  | "succeeded"
  | "failed"
  | "cancelled"
  | "refunded";

export interface Payment {
  id: Id;
  orderId: Id;
  method: PaymentMethod;
  status: PaymentStatus;
  amountMinor: MinorUnits;
  currency: CurrencyCode;
  providerReference?: string;
  amountReceivedMinor?: MinorUnits;
  changeMinor?: MinorUnits;
  idempotencyScope: string;
  idempotencyKey: string;
  requestFingerprint: string;
  createdAt: string;
  updatedAt: string;
}

export interface Receipt {
  id: Id;
  orderId: Id;
  paymentId: Id;
  receiptNumber: string;
  issuedAt: string;
  customerId: Id;
  employeeId: Id;
  currency: CurrencyCode;
  items: Array<
    Pick<
      OrderItem,
      "productId" | "productEan" | "productName" | "quantity" | "unitPriceMinor" | "lineTotalMinor"
    >
  >;
  totalMinor: MinorUnits;
  paymentMethod: PaymentMethod;
}

export interface SaleEmployeeReference {
  employeeId: Id;
  displayNameSnapshot?: string;
}

export type SaleCompletedEvent = SharedSaleCompletedEvent;
