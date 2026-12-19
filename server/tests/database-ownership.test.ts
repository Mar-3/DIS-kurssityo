import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import test from 'node:test';

const root = resolve(import.meta.dirname, '../..');
const read = (path: string) => readFileSync(resolve(root, path), 'utf8');

const ownedTables = (sql: string) => [...sql.matchAll(/CREATE TABLE\s+(?:IF NOT EXISTS\s+)?app\.([a-z0-9_]+)/gi)].map((match) => match[1]);
const references = (sql: string) => [...sql.matchAll(/REFERENCES\s+app\.([a-z0-9_]+)/gi)].map((match) => match[1]);

test('fresh database initialization allocates only module-owned tables', () => {
  const employees = read('postgres/init/employees/01-schema.sql');
  const inventory = read('postgres/init/inventory/01-schema.sql');
  const sales = read('postgres/init/sales/01-schema.sql');

  assert.deepEqual(ownedTables(employees), ['role', 'employee', 'useraccount', 'rolepermissionlink', 'auditrecord']);
  assert.deepEqual(ownedTables(inventory), [
    'product', 'location', 'productlocation', 'supplier', 'productsupplier', 'supplyorder', 'supplyorderproduct', 'deliveryreceipt',
    'deliveryreceiptitem', 'stockmovement', 'processedsaleevent', 'catalogoutbox',
  ]);
  assert.deepEqual(ownedTables(sales), ['customer', 'customerorder', 'orderitem', 'payment', 'receipt', 'salesoutbox', 'product']);

  assert.deepEqual(references(employees).sort(), ['employee', 'employee', 'role', 'role'].sort());
  assert.deepEqual(references(inventory).sort(), [
    'deliveryreceipt', 'location', 'location', 'product', 'product', 'product', 'product', 'product', 'product',
    'supplier', 'supplier', 'supplier', 'supplyorder', 'supplyorder', 'supplyorderproduct',
  ].sort());
  assert.deepEqual(references(sales).sort(), ['customer', 'customerorder', 'customerorder', 'customerorder', 'customerorder', 'payment'].sort());
  assert.match(sales, /handleremployeeid BIGINT NOT NULL,\s*roleid BIGINT,/);
  assert.match(sales, /productid BIGINT NOT NULL,/);
  assert.match(sales, /GRANT SELECT ON app\.product TO sales_application/);
  assert.doesNotMatch(sales, /GRANT\s+(?:INSERT|UPDATE|DELETE|ALL).*app\.product/i);
});

test('Compose retains persistent volumes and mounts a separate schema per database', () => {
  const compose = read('postgres/docker-compose.yml');
  for (const [service, init] of [['employees', 'employees'], ['inventory', 'inventory'], ['sales', 'sales']]) {
    const section = compose.split(`  ${service}:`)[1]?.split('\n  [a-z]')[0] ?? '';
    assert.ok(section.includes(`./init/${init}:/docker-entrypoint-initdb.d:ro`));
  }
  assert.match(compose, /db1_data:\/var\/lib\/postgresql/);
  assert.match(compose, /db2_data:\/var\/lib\/postgresql/);
  assert.match(compose, /db3_data:\/var\/lib\/postgresql/);
  assert.match(compose, /wal_level=logical/);
});

test('existing database cleanup is explicitly gated and preserves data rows', () => {
  for (const module of ['employees', 'inventory', 'sales']) {
    const migration = read(`postgres/migrations/${module}/V20261217_02__retire_empty_nonowned_tables.sql`);
    assert.match(migration, /app\.ownership_migration_approved/);
    assert.match(migration, /app\.ownership_backup_reference/);
    assert.match(migration, /IF has_rows THEN RAISE EXCEPTION/);
    assert.doesNotMatch(migration, /\b(?:DELETE|TRUNCATE|CASCADE)\b/i);
  }
  const salesCleanup = read('postgres/migrations/sales/V20261217_02__retire_empty_nonowned_tables.sql');
  assert.match(salesCleanup, /app\.product/); // Product is retained as the replicated catalog.
});

test('each primary has a streaming standby; Inventory and Sales are synchronous', () => {
  const compose = read('postgres/docker-compose.yml');
  for (const module of ['employees', 'inventory', 'sales']) {
    assert.match(compose, new RegExp(`\\n  ${module}-standby:`));
    assert.match(compose, new RegExp(`STANDBY_NAME: ${module}_standby`));
    assert.ok(read(`postgres/init/${module}/90-streaming-replication.sh`).includes('/replication/configure-primary.sh'));
  }
  assert.match(compose, /SYNCHRONOUS_STANDBY_NAMES: "FIRST 1 \(inventory_standby\)"/);
  assert.match(compose, /SYNCHRONOUS_STANDBY_NAMES: "FIRST 1 \(sales_standby\)"/);
  assert.match(compose, /SYNCHRONOUS_STANDBY_NAMES: ""/);
});
