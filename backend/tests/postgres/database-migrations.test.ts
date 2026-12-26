/**
 * Upgrades databases from every earlier schema with postgres/migrations. Opt-in: needs
 * SETUP_TEST_DATABASE_URL, a superuser URL of a disposable server, and `psql`. The tests create their
 * own databases on it and drop them again. See backend/tests/README.md.
 */
import assert from "node:assert/strict";
import { resolve } from "node:path";
import { after, before, test } from "node:test";
import { LEGACY_SCHEMAS, MODULES, RETIREMENT, TestServer, migrationFile, migrations, type Module } from "../../test-support/setup-databases.js";

const url = process.env.SETUP_TEST_DATABASE_URL;
const skip = url ? false : "set SETUP_TEST_DATABASE_URL to run database setup tests";
const server = new TestServer(url ?? "postgresql://unused");
const VERSIONS = ["original", "2026-12-17", "2026-12-26"] as const;
type Version = (typeof VERSIONS)[number];

before(async () => { if (url) await server.start(); });
after(async () => { if (url) await server.stop(); });

const HASH = "a".repeat(64);
const uuid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const order = (n: number, cart = n) => `INSERT INTO app.customerorder (id, cartid, customerid, employeeid, currency, subtotalminor, totalminor, idempotencykey, requestfingerprint)
  VALUES ('${uuid(n)}', '${uuid(100 + cart)}', '7', '4', 'EUR', 500, 500, 'order-${n}', 'f');`;
const payment = (n: number, orderNumber: number) => `INSERT INTO app.payment (id, orderid, method, status, amountminor, currency, idempotencyscope, idempotencykey, requestfingerprint)
  VALUES ('${uuid(200 + n)}', '${uuid(orderNumber)}', 'cash', 'succeeded', 500, 'EUR', '4', 'pay-${n}', 'f');`;
const delivery = (n: number) => `INSERT INTO app.deliveryreceipt (supplierid, supplierdeliveryreference, idempotencykey, payloadfingerprint, receivedbyemployeeid, receivedat)
  VALUES (7, 'D-1', 'delivery-${n}', '${HASH}', 3, now());`;

/** IDs start at 7, as in a database whose first rows were deleted. */
const from7 = (...tables: string[]) => tables.map((table) => `ALTER TABLE app.${table} ALTER COLUMN id RESTART WITH 7;`).join("");
const inventoryFrom7 = from7("product", "supplier", "supplyorder", "location");
const product = "INSERT INTO app.product (name, ean, buyinpriceminor, salepriceminor, currency) VALUES ('Old coffee', '4006381333931', 100, 250, 'EUR');";
const supply = "INSERT INTO app.supplier (name) VALUES ('Old supplier'); INSERT INTO app.supplyorder (supplierid) VALUES (7);";
const employee = `${from7("role", "employee")} INSERT INTO app.role (name) VALUES ('cashier'); INSERT INTO app.employee (firstname, roleid) VALUES ('Old', 7);`;
const customer = `${from7("customer")} INSERT INTO app.customer (name) VALUES ('Old customer');`;

/** Rows that the upgrade must keep. */
const oldRows: Record<Version, Record<Module, string>> = {
  original: {
    employees: employee,
    inventory: `${inventoryFrom7} ${supply}
      INSERT INTO app.product (name) VALUES ('Old coffee');
      INSERT INTO app.supplyorderproduct (productid, supplyorderid) VALUES (7, 7);
      INSERT INTO app.location (name, productid, quantity) VALUES ('Shelf', 7, 5), ('Storage', 7, 8);`,
    sales: customer,
  },
  "2026-12-17": {
    employees: employee,
    inventory: `${inventoryFrom7} ${supply} ${product} ${delivery(1)}
      INSERT INTO app.location (name, productid, quantity, code) VALUES ('Shelf', 7, 5, 'A-1'), ('Storage', 7, 8, NULL);
      INSERT INTO app.processedsaleevent (eventid, saleid, payloadfingerprint) VALUES ('${uuid(1)}', 12, '${HASH}');`,
    sales: customer,
  },
  "2026-12-26": {
    employees: employee,
    inventory: `${inventoryFrom7} ${supply} ${product} ${delivery(1)}
      UPDATE app.product SET stockquantity = 13;
      INSERT INTO app.location (name, code) VALUES ('Shelf', 'A-1'), ('Storage', 'A-2');
      INSERT INTO app.productlocation (productid, locationid) VALUES (7, 7), (7, 8);`,
    sales: `${customer} ${order(1)} ${order(2)} ${payment(1, 1)}`,
  },
};

/** What the owner of an original database supplies once V20261217_01 has added the columns. */
const ownerValues = `UPDATE app.product SET ean = '4006381333931', buyinpriceminor = 100, salepriceminor = 250, currency = 'EUR';
  UPDATE app.supplyorderproduct SET orderedquantity = 4, unitbuyinpriceminorsnapshot = 100, currency = 'EUR', productnamesnapshot = 'Old coffee';`;

async function createOld(version: Version, module: Module, label: string): Promise<string> {
  const database = await server.createDatabase(`${label}_${module}`);
  await server.runFile(database, resolve(LEGACY_SCHEMAS, version === "original" ? "original.sql" : `${version}/${module}.sql`));
  return database;
}

async function migrate(database: string, module: Module, afterFirst?: string): Promise<void> {
  for (const [index, name] of migrations(module).entries()) {
    await server.runFile(database, migrationFile(module, name));
    if (index === 0 && afterFirst) await server.query(database, afterFirst);
  }
}

/** One line per thing the API relies on. Unique indexes include their name, which the API reads from errors. */
async function describe(database: string): Promise<string[]> {
  const result = await server.query(database, `
    SELECT format('%s.%s %s(%s) %s', table_name, column_name, data_type, character_maximum_length,
                  CASE is_nullable WHEN 'YES' THEN 'null' ELSE 'not null' END) AS line
      FROM information_schema.columns WHERE table_schema = 'app'
    UNION ALL
    SELECT format('%s.%s default %s', table_name, column_name, column_default)
      FROM information_schema.columns WHERE table_schema = 'app' AND column_default IS NOT NULL
    UNION ALL
    SELECT format('%s.%s identity', table_name, column_name)
      FROM information_schema.columns WHERE table_schema = 'app' AND is_identity = 'YES'
    UNION ALL
    SELECT format('%s %s', c.relname, replace(pg_get_constraintdef(k.oid), ' ON DELETE RESTRICT', ''))
      FROM pg_constraint k JOIN pg_class c ON c.oid = k.conrelid WHERE k.connamespace = 'app'::regnamespace AND k.contype IN ('c', 'f')
    UNION ALL
    SELECT CASE WHEN i.indisunique THEN pg_get_indexdef(i.indexrelid)
                ELSE regexp_replace(pg_get_indexdef(i.indexrelid), 'INDEX \\S+ ON', 'INDEX ON') END
      FROM pg_index i JOIN pg_class c ON c.oid = i.indrelid WHERE c.relnamespace = 'app'::regnamespace
    UNION ALL
    SELECT format('publication %s: %s %s', pubname, tablename, attnames) FROM pg_publication_tables`);
  return result.rows.map((row) => String(row.line)).sort();
}

const ids = async (database: string, table: string) =>
  (await server.query(database, `SELECT id::text FROM app.${table} ORDER BY id`)).rows.map((row) => String(row.id));

for (const version of VERSIONS) {
  test(`the ${version} schema upgrades to the current one, twice, and keeps its rows`, { skip }, async () => {
    for (const module of MODULES) {
      const fresh = await server.createFresh(module, `${version}_fresh`);
      const old = await createOld(version, module, `${version}_old`);
      await server.query(old, oldRows[version][module]);
      await migrate(old, module, version === "original" && module === "inventory" ? ownerValues : undefined);
      const upgraded = await describe(old);
      await migrate(old, module);
      assert.deepEqual(await describe(old), upgraded, `${module}: a second run changes nothing`);

      const missing = (await describe(fresh)).filter((line) => !upgraded.includes(line));
      assert.deepEqual(missing, [], `${module}: missing after the upgrade`);
      const required = await server.query(old, `SELECT table_name, column_name FROM information_schema.columns
        WHERE table_schema = 'app' AND is_nullable = 'NO' AND column_default IS NULL AND is_identity = 'NO'`);
      const known = await server.query(fresh, "SELECT table_name, column_name FROM information_schema.columns WHERE table_schema = 'app'");
      const columns = new Set(known.rows.map((row) => `${row.table_name}.${row.column_name}`));
      const tables = new Set(known.rows.map((row) => String(row.table_name)));
      assert.deepEqual(required.rows.filter((row) => tables.has(row.table_name) && !columns.has(`${row.table_name}.${row.column_name}`)), [],
        `${module}: old columns that the API does not fill must be optional`);

      if (module === "employees") {
        assert.deepEqual(await ids(old, "employee"), ["7"]);
        assert.equal((await server.query(old, "SELECT r.name FROM app.employee e JOIN app.role r ON r.id = e.roleid")).rows[0]!.name, "cashier");
        assert.equal((await server.query(old, "INSERT INTO app.employee (firstname, roleid) VALUES ('New', 7) RETURNING id")).rows[0]!.id, "8");
      } else if (module === "inventory") {
        assert.deepEqual([await ids(old, "product"), await ids(old, "supplyorder"), await ids(old, "location")], [["7"], ["7"], ["7", "8"]]);
        const stock = await server.query(old, `SELECT p.stockquantity, array_agg(l.locationid::int ORDER BY l.locationid) AS locations
          FROM app.product p JOIN app.productlocation l ON l.productid = p.id GROUP BY p.id`);
        assert.deepEqual(stock.rows, [{ stockquantity: "13", locations: [7, 8] }]);
        if (version === "2026-12-17") {
          assert.deepEqual((await server.query(old, "SELECT eventid, saleid FROM app.processedsaleevent")).rows, [{ eventid: uuid(1), saleid: "12" }]);
        }
        const added = await server.query(old, "INSERT INTO app.product (name, ean, buyinpriceminor, salepriceminor, currency) VALUES ('New', '96385074', 1, 2, 'EUR') RETURNING id");
        assert.equal(added.rows[0]!.id, "8");
      } else {
        assert.deepEqual(await ids(old, "customer"), ["7"]);
        if (version === "2026-12-26") {
          assert.deepEqual([await ids(old, "customerorder"), await ids(old, "payment")], [[uuid(1), uuid(2)], [uuid(201)]]);
          assert.deepEqual((await server.query(old, "SELECT DISTINCT customerrecordid FROM app.customerorder")).rows, [{ customerrecordid: "7" }], "orders are linked to their customer");
        }
        assert.equal((await server.query(old, "INSERT INTO app.customer (name) VALUES ('New') RETURNING id")).rows[0]!.id, "8");
      }
    }
  });
}

/** Data that an owner has to sort out first, the migration that must stop, and the table that must keep its rows. */
const blocked: readonly {
  readonly what: string; readonly version: Version; readonly module: Module; readonly rows: string;
  readonly stops: RegExp; readonly message: RegExp; readonly table: string;
}[] = [
  { what: "a supplier delivery received twice", version: "2026-12-26", module: "inventory", table: "deliveryreceipt",
    rows: `${oldRows["2026-12-26"].inventory} ${delivery(2)}`, stops: /unique_supplier_delivery_reference/, message: /several receipts/ },
  { what: "an order paid twice", version: "2026-12-26", module: "sales", table: "payment",
    rows: `${order(1)} ${payment(1, 1)} ${payment(2, 1)}`, stops: /one_successful_payment_per_order/, message: /more than one successful payment/ },
  { what: "a cart with two orders", version: "2026-12-26", module: "sales", table: "customerorder",
    rows: `${order(1)} ${order(2, 1)}`, stops: /one_order_per_cart/, message: /more than one order/ },
  { what: "orders in the old numeric format", version: "original", module: "sales", table: "customerorder",
    rows: `${customer} INSERT INTO app.role (name) VALUES ('r'); INSERT INTO app.employee (firstname, roleid) VALUES ('e', 1);
      INSERT INTO app.customerorder (firstname, customerid, handleremployeeid, roleid) VALUES ('f', 7, 1, 1);`,
    stops: /wire_sales_runtime/, message: /legacy order\/payment\/receipt data exists/ },
  { what: "products without an EAN or price", version: "original", module: "inventory", table: "product",
    rows: oldRows.original.inventory, stops: /complete_runtime_schema/, message: /no EAN, buy-in price/ },
  { what: "a location code used for two products", version: "2026-12-17", module: "inventory", table: "location",
    rows: `${product} ${product.replace("4006381333931", "96385074")}
      INSERT INTO app.location (name, productid, quantity, code) VALUES ('Shelf', 1, 5, 'A-1'), ('Shelf', 2, 5, 'a-1');`,
    stops: /complete_runtime_schema/, message: /share a code/ },
];

for (const [index, { what, version, module, rows, stops, message, table }] of blocked.entries()) {
  test(`migration stops at ${what} and changes nothing`, { skip }, async () => {
    const database = await createOld(version, module, `blocked${index}`);
    await server.query(database, rows);
    const kept = await ids(database, table);
    for (const name of migrations(module)) {
      if (!stops.test(name)) { await server.runFile(database, migrationFile(module, name)); continue; }
      const schema = await describe(database);
      await assert.rejects(server.runFile(database, migrationFile(module, name)), message);
      assert.deepEqual(await describe(database), schema);
      assert.deepEqual(await ids(database, table), kept);
      assert.equal((await server.query(database, "SELECT 1 FROM app.schemamigrations WHERE version = $1", [name.replace(".sql", "")])).rowCount, 0);
      return;
    }
    assert.fail("the migration was not found");
  });
}

test("the script that drops tables refuses to run without approval", { skip }, async () => {
  for (const module of MODULES) {
    const database = await createOld("original", module, "retire");
    await server.runFile(database, migrationFile(module, migrations(module)[0]!));
    const schema = await describe(database);
    await assert.rejects(server.runFile(database, migrationFile(module, RETIREMENT)), /requires reviewed approval/);
    assert.deepEqual(await describe(database), schema);
  }
});
