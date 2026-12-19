import { useState } from 'react';
import { api, hasPermission, money } from '../lib/api.js';
import { Badge, Card, Empty, PageHeader, useLoader } from '../lib/ui.jsx';
import { CreateOrderDrawer } from './SupplyOrdersPage.jsx';

/** Products at or below their reorder level, with a shortcut to order them from a supplier. */
export default function ReorderPage({ user, navigate }) {
  const items = useLoader(() => api('/inventory/reorder-items').then((data) => data.items));
  const canOrder = hasPermission(user, 'inventory.orders.manage') && hasPermission(user, 'inventory.suppliers.manage');
  const suppliers = useLoader(() => (canOrder ? api('/inventory/suppliers').then((data) => data.items.filter((s) => s.active)) : Promise.resolve([])));
  const [supplierId, setSupplierId] = useState('');
  const [ordering, setOrdering] = useState(false);
  const rows = items.data ?? [];
  // Suggest refilling to twice the reorder level.
  const suggested = (item) => Math.max(1, item.reorderLevel * 2 - item.currentQuantity);

  return (
    <>
      <PageHeader eyebrow="Inventory" title="Reorder list">
        <button type="button" onClick={items.reload}>Refresh</button>
      </PageHeader>
      <Card className="flush" title={`${rows.length} product(s) at or below reorder level`} actions={canOrder && rows.length > 0 && (
        <div className="row">
          <select value={supplierId} onChange={(event) => setSupplierId(event.target.value)} style={{ width: 'auto' }}>
            <option value="">Choose supplier…</option>
            {(suppliers.data ?? []).map((supplier) => <option key={supplier.id} value={supplier.id}>{supplier.name}</option>)}
          </select>
          <button type="button" className="primary" disabled={!supplierId} onClick={() => setOrdering(true)}>Create supply order</button>
        </div>
      )}>
        {rows.length === 0 ? <Empty>{items.loading ? 'Loading…' : 'Nothing to reorder. Set reorder levels on products to use this list.'}</Empty> : (
          <div className="table-wrap">
            <table>
              <thead><tr><th>Product</th><th>EAN</th><th className="num">In stock</th><th className="num">Reorder level</th><th className="num">Suggested order</th><th className="num">Buy-in</th></tr></thead>
              <tbody>{rows.map((item) => (
                <tr key={item.product.id}>
                  <td><strong>{item.product.name}</strong></td>
                  <td className="mono">{item.product.ean}</td>
                  <td className="num"><Badge tone={item.currentQuantity === 0 ? 'danger' : 'warning'}>{item.currentQuantity}</Badge></td>
                  <td className="num">{item.reorderLevel}</td>
                  <td className="num">{suggested(item)}</td>
                  <td className="num">{money(item.product.pricing.buyInPriceMinor, item.product.pricing.currency)}</td>
                </tr>
              ))}</tbody>
            </table>
          </div>
        )}
      </Card>
      {ordering && (
        <CreateOrderDrawer
          suppliers={suppliers.data ?? []}
          initialSupplierId={supplierId}
          initialLines={rows.map((item) => ({ productId: item.product.id, orderedQuantity: suggested(item) }))}
          onClose={() => setOrdering(false)}
          onCreated={() => { setOrdering(false); navigate('supply-orders'); }}
        />
      )}
      {!canOrder && <p className="faint" style={{ marginTop: '0.8rem' }}>Ordering requires supply-order and supplier permissions.</p>}
    </>
  );
}
