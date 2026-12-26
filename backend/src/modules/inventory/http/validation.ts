import { ValidationError, type PublicErrorDetail } from "../../../shared/errors/app-error.js";
import type { Validator, ValidationResult } from "../../../http/middleware/validate.js";
import type {
  CreateLocationInput,
  CreateProductInput,
  CreateSupplierInput,
  CreateSupplyOrderInput,
  PricingValues,
  UpdateLocationInput,
  UpdatePricingInput,
  UpdateProductInput,
  UpdateSupplierInput,
} from "../domain/models.js";

type RecordValue = Record<string, unknown>;

function objectValue(input: unknown): RecordValue {
  if (typeof input !== "object" || input === null || Array.isArray(input)) {
    throw new ValidationError([{ field: "body", issue: "Must be a JSON object." }]);
  }
  return input as RecordValue;
}

function onlyKeys(value: RecordValue, allowed: readonly string[]): void {
  const unexpected = Object.keys(value).filter((key) => !allowed.includes(key));
  if (unexpected.length) throw new ValidationError(unexpected.map((field) => ({ field, issue: "Is not a supported field." })));
}

function stringField(value: unknown, field: string, options: { readonly max?: number; readonly allowEmpty?: boolean } = {}): string {
  if (typeof value !== "string") throw new ValidationError([{ field, issue: "Must be a string." }]);
  if (!options.allowEmpty && !value.trim()) throw new ValidationError([{ field, issue: "Must not be empty." }]);
  if (options.max !== undefined && value.length > options.max) {
    throw new ValidationError([{ field, issue: `Must not exceed ${options.max} characters.` }]);
  }
  return value;
}

function integerField(value: unknown, field: string, minimum = 0): number {
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value < minimum) {
    throw new ValidationError([{ field, issue: `Must be a safe integer greater than or equal to ${minimum}.` }]);
  }
  return value;
}

function nonZeroIntegerField(value: unknown, field: string): number {
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value === 0) {
    throw new ValidationError([{ field, issue: "Must be a non-zero safe integer." }]);
  }
  return value;
}

function parse<T>(parser: (input: unknown) => T): Validator<T> {
  return {
    parse(input): ValidationResult<T> {
      try {
        return { success: true, data: parser(input) };
      } catch (error) {
        if (error instanceof ValidationError) return { success: false, issues: error.details ?? [] };
        const issue: PublicErrorDetail = { field: "request", issue: "Could not parse the request." };
        return { success: false, issues: [issue] };
      }
    },
  };
}

export const createProductBody = parse<CreateProductInput>((input) => {
  const body = objectValue(input);
  onlyKeys(body, ["name", "ean", "buyInPriceMinor", "salePriceMinor", "currency", "reorderLevel"]);
  return {
    name: stringField(body.name, "name", { max: 200 }),
    ean: stringField(body.ean, "ean", { max: 14 }),
    buyInPriceMinor: integerField(body.buyInPriceMinor, "buyInPriceMinor"),
    salePriceMinor: integerField(body.salePriceMinor, "salePriceMinor"),
    currency: stringField(body.currency, "currency", { max: 3 }),
    ...(body.reorderLevel !== undefined ? { reorderLevel: integerField(body.reorderLevel, "reorderLevel") } : {}),
  };
});

export const updateProductBody = parse<UpdateProductInput>((input) => {
  const body = objectValue(input);
  onlyKeys(body, ["name", "ean", "active", "expected"]);
  if (!Object.keys(body).some((key) => key !== "expected")) throw new ValidationError([{ field: "body", issue: "Must include at least one supported field." }]);
  if (body.active !== undefined && typeof body.active !== "boolean") {
    throw new ValidationError([{ field: "active", issue: "Must be a boolean." }]);
  }
  return {
    ...(body.name !== undefined ? { name: stringField(body.name, "name", { max: 200 }) } : {}),
    ...(body.ean !== undefined ? { ean: stringField(body.ean, "ean", { max: 14 }) } : {}),
    ...(body.active !== undefined ? { active: body.active as boolean } : {}),
    ...(body.expected !== undefined ? { expected: expectedDetails(body.expected) } : {}),
  };
});

function expectedDetails(input: unknown): NonNullable<UpdateProductInput["expected"]> {
  const value = objectValue(input);
  onlyKeys(value, ["name", "ean", "active"]);
  if (value.active !== undefined && typeof value.active !== "boolean") {
    throw new ValidationError([{ field: "expected.active", issue: "Must be a boolean." }]);
  }
  return {
    ...(value.name !== undefined ? { name: stringField(value.name, "expected.name", { max: 200 }) } : {}),
    ...(value.ean !== undefined ? { ean: stringField(value.ean, "expected.ean", { max: 14 }) } : {}),
    ...(value.active !== undefined ? { active: value.active as boolean } : {}),
  };
}

export const pricingBody = parse<UpdatePricingInput>((input) => {
  const body = objectValue(input);
  onlyKeys(body, ["buyInPriceMinor", "salePriceMinor", "currency", "expected"]);
  if (body.expected === undefined) return pricingValues(body);
  const expected = objectValue(body.expected);
  onlyKeys(expected, ["buyInPriceMinor", "salePriceMinor", "currency"]);
  return { ...pricingValues(body), expected: pricingValues(expected, "expected.") };
});

function pricingValues(value: RecordValue, prefix = ""): PricingValues {
  return {
    buyInPriceMinor: integerField(value.buyInPriceMinor, `${prefix}buyInPriceMinor`),
    salePriceMinor: integerField(value.salePriceMinor, `${prefix}salePriceMinor`),
    currency: stringField(value.currency, `${prefix}currency`, { max: 3 }),
  };
}

export const reorderLevelBody = parse<{ readonly minimumQuantity: number }>((input) => {
  const body = objectValue(input);
  onlyKeys(body, ["minimumQuantity"]);
  return { minimumQuantity: integerField(body.minimumQuantity, "minimumQuantity") };
});

export const stockAdjustmentBody = parse<{
  readonly delta: number;
  readonly reason: "manual_adjustment" | "correction";
  readonly note?: string;
}>((input) => {
  const body = objectValue(input);
  onlyKeys(body, ["delta", "reason", "note"]);
  const reason = stringField(body.reason, "reason", { max: 32 });
  if (reason !== "manual_adjustment" && reason !== "correction") {
    throw new ValidationError([{ field: "reason", issue: "Must be manual_adjustment or correction." }]);
  }
  return {
    delta: nonZeroIntegerField(body.delta, "delta"),
    reason,
    ...(body.note !== undefined ? { note: stringField(body.note, "note", { max: 1000, allowEmpty: true }) } : {}),
  };
});

export const productIdParams = parse<{ readonly productId: string }>((input) => {
  const params = objectValue(input);
  return { productId: stringField(params.productId, "productId", { max: 100 }) };
});

export const productListQuery = parse<{
  readonly query?: string;
  readonly active?: boolean;
  readonly locationId?: string;
  readonly belowReorderLevel?: boolean;
  readonly limit: number;
  readonly cursor: number;
}>((input) => {
  const query = objectValue(input);
  const parseBoolean = (value: unknown, field: string): boolean | undefined => {
    if (value === undefined) return undefined;
    if (value === true || value === "true") return true;
    if (value === false || value === "false") return false;
    throw new ValidationError([{ field, issue: "Must be true or false." }]);
  };
  const parseBoundedInteger = (value: unknown, field: string, fallback: number, maximum: number): number => {
    if (value === undefined) return fallback;
    const parsed = typeof value === "string" && /^\d+$/.test(value) ? Number(value) : value;
    const number = integerField(parsed, field);
    if (number > maximum) throw new ValidationError([{ field, issue: `Must not exceed ${maximum}.` }]);
    return number;
  };
  const active = parseBoolean(query.active, "active");
  const belowReorderLevel = parseBoolean(query.belowReorderLevel, "belowReorderLevel");
  return {
    ...(query.q !== undefined ? { query: stringField(query.q, "q", { max: 200, allowEmpty: true }) } : {}),
    ...(active !== undefined ? { active } : {}),
    ...(query.locationId !== undefined ? { locationId: stringField(query.locationId, "locationId", { max: 100 }) } : {}),
    ...(belowReorderLevel !== undefined ? { belowReorderLevel } : {}),
    limit: parseBoundedInteger(query.limit, "limit", 50, 100),
    cursor: parseBoundedInteger(query.cursor, "cursor", 0, Number.MAX_SAFE_INTEGER),
  };
});

export const eanParams = parse<{ readonly ean: string }>((input) => {
  const params = objectValue(input);
  return { ean: stringField(params.ean, "ean", { max: 14 }) };
});

export const locationParams = parse<{ readonly locationId: string }>((input) => {
  const params = objectValue(input);
  return { locationId: stringField(params.locationId, "locationId", { max: 100 }) };
});

export const supplierParams = parse<{ readonly supplierId: string }>((input) => {
  const params = objectValue(input);
  return { supplierId: stringField(params.supplierId, "supplierId", { max: 100 }) };
});

export const productLocationParams = parse<{ readonly productId: string; readonly locationId: string }>((input) => {
  const params = objectValue(input);
  return {
    productId: stringField(params.productId, "productId", { max: 100 }),
    locationId: stringField(params.locationId, "locationId", { max: 100 }),
  };
});

export const productSupplierParams = parse<{ readonly productId: string; readonly supplierId: string }>((input) => {
  const params = objectValue(input);
  return {
    productId: stringField(params.productId, "productId", { max: 100 }),
    supplierId: stringField(params.supplierId, "supplierId", { max: 100 }),
  };
});

export const orderParams = parse<{ readonly orderId: string }>((input) => {
  const params = objectValue(input);
  return { orderId: stringField(params.orderId, "orderId", { max: 100 }) };
});

export const createLocationBody = parse<CreateLocationInput>((input) => {
  const body = objectValue(input);
  onlyKeys(body, ["code", "name", "description"]);
  return {
    code: stringField(body.code, "code", { max: 80 }),
    name: stringField(body.name, "name", { max: 200 }),
    ...(body.description !== undefined ? { description: stringField(body.description, "description", { max: 1000, allowEmpty: true }) } : {}),
  };
});

export const updateLocationBody = parse<UpdateLocationInput>((input) => {
  const body = objectValue(input);
  onlyKeys(body, ["name", "description", "active"]);
  if (!Object.keys(body).length) throw new ValidationError([{ field: "body", issue: "Must include at least one supported field." }]);
  if (body.active !== undefined && typeof body.active !== "boolean") {
    throw new ValidationError([{ field: "active", issue: "Must be a boolean." }]);
  }
  return {
    ...(body.name !== undefined ? { name: stringField(body.name, "name", { max: 200 }) } : {}),
    ...(body.description !== undefined ? { description: stringField(body.description, "description", { max: 1000, allowEmpty: true }) } : {}),
    ...(body.active !== undefined ? { active: body.active as boolean } : {}),
  };
});

export const createSupplierBody = parse<CreateSupplierInput>((input) => {
  const body = objectValue(input);
  onlyKeys(body, ["name", "externalReference", "contact", "email", "phone", "address"]);
  return {
    name: stringField(body.name, "name", { max: 200 }),
    ...(body.externalReference !== undefined ? { externalReference: stringField(body.externalReference, "externalReference", { max: 120 }) } : {}),
    ...(body.contact !== undefined ? { contact: stringField(body.contact, "contact", { max: 200, allowEmpty: true }) } : {}),
    ...(body.email !== undefined ? { email: stringField(body.email, "email", { max: 254, allowEmpty: true }) } : {}),
    ...(body.phone !== undefined ? { phone: stringField(body.phone, "phone", { max: 80, allowEmpty: true }) } : {}),
    ...(body.address !== undefined ? { address: stringField(body.address, "address", { max: 1000, allowEmpty: true }) } : {}),
  };
});

export const updateSupplierBody = parse<UpdateSupplierInput>((input) => {
  const body = objectValue(input);
  onlyKeys(body, ["name", "contact", "email", "phone", "address", "active"]);
  if (!Object.keys(body).length) throw new ValidationError([{ field: "body", issue: "Must include at least one supported field." }]);
  if (body.active !== undefined && typeof body.active !== "boolean") {
    throw new ValidationError([{ field: "active", issue: "Must be a boolean." }]);
  }
  return {
    ...(body.name !== undefined ? { name: stringField(body.name, "name", { max: 200 }) } : {}),
    ...(body.contact !== undefined ? { contact: stringField(body.contact, "contact", { max: 200, allowEmpty: true }) } : {}),
    ...(body.email !== undefined ? { email: stringField(body.email, "email", { max: 254, allowEmpty: true }) } : {}),
    ...(body.phone !== undefined ? { phone: stringField(body.phone, "phone", { max: 80, allowEmpty: true }) } : {}),
    ...(body.address !== undefined ? { address: stringField(body.address, "address", { max: 1000, allowEmpty: true }) } : {}),
    ...(body.active !== undefined ? { active: body.active as boolean } : {}),
  };
});

export const supplierQuery = parse<{ readonly query?: string }>((input) => {
  const query = objectValue(input);
  return query.q === undefined ? {} : { query: stringField(query.q, "q", { max: 200, allowEmpty: true }) };
});

export const receiptListQuery = parse<{
  readonly type?: "supplier_purchase" | "customer_purchase";
  readonly since?: string;
  readonly until?: string;
  readonly limit: number;
  readonly cursor: number;
}>((input) => {
  const query = objectValue(input);
  const typeValue = query.type === undefined ? undefined : stringField(query.type, "type", { max: 32 });
  if (typeValue !== undefined && typeValue !== "supplier_purchase" && typeValue !== "customer_purchase") {
    throw new ValidationError([{ field: "type", issue: "Must be supplier_purchase or customer_purchase." }]);
  }
  const parseDate = (value: unknown, field: string): string | undefined => {
    if (value === undefined) return undefined;
    const raw = stringField(value, field, { max: 64 });
    const timestamp = Date.parse(raw);
    if (!Number.isFinite(timestamp)) throw new ValidationError([{ field, issue: "Must be a valid date/time." }]);
    return new Date(timestamp).toISOString();
  };
  const parseBoundedInteger = (value: unknown, field: string, fallback: number, minimum: number, maximum: number): number => {
    if (value === undefined) return fallback;
    const parsed = typeof value === "string" && /^\d+$/.test(value) ? Number(value) : value;
    const number = integerField(parsed, field, minimum);
    if (number > maximum) throw new ValidationError([{ field, issue: `Must not exceed ${maximum}.` }]);
    return number;
  };
  const since = parseDate(query.since, "since");
  const until = parseDate(query.until, "until");
  if (since && until && since > until) throw new ValidationError([{ field: "since", issue: "Must be earlier than or equal to until." }]);
  return {
    ...(typeValue ? { type: typeValue } : {}),
    ...(since ? { since } : {}),
    ...(until ? { until } : {}),
    limit: parseBoundedInteger(query.limit, "limit", 50, 1, 100),
    cursor: parseBoundedInteger(query.cursor, "cursor", 0, 0, Number.MAX_SAFE_INTEGER),
  };
});

export const productSupplierBody = parse<{ readonly supplierProductCode?: string }>((input) => {
  const body = objectValue(input);
  onlyKeys(body, ["supplierProductCode"]);
  return body.supplierProductCode === undefined
    ? {}
    : { supplierProductCode: stringField(body.supplierProductCode, "supplierProductCode", { max: 120 }) };
});

export const createSupplyOrderBody = parse<Omit<CreateSupplyOrderInput, "createdByEmployeeId">>((input) => {
  const body = objectValue(input);
  onlyKeys(body, ["supplierId", "items", "expectedAt", "note"]);
  if (!Array.isArray(body.items)) throw new ValidationError([{ field: "items", issue: "Must be an array." }]);
  const items = body.items.map((entry, index) => {
    const item = objectValue(entry);
    onlyKeys(item, ["productId", "orderedQuantity"]);
    return {
      productId: stringField(item.productId, `items[${index}].productId`, { max: 100 }),
      orderedQuantity: integerField(item.orderedQuantity, `items[${index}].orderedQuantity`, 1),
    };
  });
  return {
    supplierId: stringField(body.supplierId, "supplierId", { max: 100 }),
    items,
    ...(body.expectedAt !== undefined ? { expectedAt: stringField(body.expectedAt, "expectedAt", { max: 64 }) } : {}),
    ...(body.note !== undefined ? { note: stringField(body.note, "note", { max: 1000, allowEmpty: true }) } : {}),
  };
});

export const orderListQuery = parse<{ readonly supplierId?: string; readonly status?: string }>((input) => {
  const query = objectValue(input);
  const status = query.status === undefined ? undefined : stringField(query.status, "status", { max: 32 });
  if (status !== undefined && !["draft", "submitted", "partially_received", "received", "cancelled"].includes(status)) {
    throw new ValidationError([{ field: "status", issue: "Must be a supported supply-order status." }]);
  }
  return {
    ...(query.supplierId !== undefined ? { supplierId: stringField(query.supplierId, "supplierId", { max: 100 }) } : {}),
    ...(status ? { status } : {}),
  };
});

export const cancelOrderBody = parse<{ readonly reason: string }>((input) => {
  const body = objectValue(input);
  onlyKeys(body, ["reason"]);
  return { reason: stringField(body.reason, "reason", { max: 500 }) };
});

export const deliveryBody = parse<{
  readonly supplierId?: string;
  readonly supplyOrderId?: string;
  readonly supplierDeliveryReference?: string;
  readonly items: readonly { readonly ean: string; readonly quantity: number; readonly supplyOrderItemId?: string }[];
  readonly note?: string;
}>((input) => {
  const body = objectValue(input);
  onlyKeys(body, ["supplierId", "supplyOrderId", "supplierDeliveryReference", "items", "note"]);
  if (!Array.isArray(body.items)) throw new ValidationError([{ field: "items", issue: "Must be an array." }]);
  const items = body.items.map((entry, index) => {
    const item = objectValue(entry);
    onlyKeys(item, ["ean", "quantity", "supplyOrderItemId"]);
    return {
      ean: stringField(item.ean, `items[${index}].ean`, { max: 14 }),
      quantity: integerField(item.quantity, `items[${index}].quantity`, 1),
      ...(item.supplyOrderItemId !== undefined ? { supplyOrderItemId: stringField(item.supplyOrderItemId, `items[${index}].supplyOrderItemId`, { max: 100 }) } : {}),
    };
  });
  return {
    ...(body.supplierId !== undefined ? { supplierId: stringField(body.supplierId, "supplierId", { max: 100 }) } : {}),
    ...(body.supplyOrderId !== undefined ? { supplyOrderId: stringField(body.supplyOrderId, "supplyOrderId", { max: 100 }) } : {}),
    ...(body.supplierDeliveryReference !== undefined ? { supplierDeliveryReference: stringField(body.supplierDeliveryReference, "supplierDeliveryReference", { max: 200 }) } : {}),
    items,
    ...(body.note !== undefined ? { note: stringField(body.note, "note", { max: 1000, allowEmpty: true }) } : {}),
  };
});

export const receiptParams = parse<{ readonly receiptType: "supplier_purchase" | "customer_purchase"; readonly receiptId: string }>((input) => {
  const params = objectValue(input);
  const receiptType = stringField(params.receiptType, "receiptType", { max: 32 });
  if (receiptType !== "supplier_purchase" && receiptType !== "customer_purchase") {
    throw new ValidationError([{ field: "receiptType", issue: "Must be supplier_purchase or customer_purchase." }]);
  }
  return { receiptType, receiptId: stringField(params.receiptId, "receiptId", { max: 100 }) };
});

