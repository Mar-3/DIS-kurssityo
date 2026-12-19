import { useState } from 'react';
import { api, dateTime, money } from '../lib/api.js';
import { Badge, Card, Drawer, Empty, Field, PageHeader, StatusBadge, Stat, useAction, useLoader } from '../lib/ui.jsx';
import { ReceiptPaper } from './ReceiptPaper.jsx';

export default function SalesReceiptsPage() {
  const receipts = useLoader(() => api('/sales/receipts').then((data) => data.items));
  const [selected, setSelected] = useState(null);
  const [orderId, setOrderId] = useState('');
  const [order, setOrder] = useState(null);
  const [run, busy] = useAction();
  const items = receipts.data ?? [];
  const today = new Date().toDateString();
  const todays = items.filter((receipt) => new Date(receipt.issuedAt).toDateString() === today);

  async function lookup(event) {
    event.preventDefault();
    const result = await run(() => api(`/sales/orders/${encodeURIComponent(orderId.trim())}`));
    if (result?.order) setOrder(result.order);
  }

  return (
    <>
      <PageHeader eyebrow="Sales" title="Sales receipts">
        <button type="button" onClick={receipts.reload}>Refresh</button>
      </PageHeader>
      <div className="stats">
        <Stat label="Receipts today" value={todays.length} />
        <Stat label="Sales today" value={money(todays.reduce((sum, receipt) => sum + receipt.totalMinor, 0))} tone="success" />
        <Stat label="Cash / card today" value={`${todays.filter((r) => r.paymentMethod === 'cash').length} / ${todays.filter((r) => r.paymentMethod === 'card').length}`} />
      </div>

      <div className="split">
        <Card title="Receipt history" className="flush">
          {items.length === 0 ? <Empty>{receipts.loading ? 'Loading…' : 'No sales yet.'}</Empty> : (
            <div className="table-wrap">
              <table>
                <thead><tr><th>Receipt</th><th>Issued</th><th>Customer</th><th>Payment</th><th className="num">Items</th><th className="num">Total</th></tr></thead>
                <tbody>
                  {items.map((receipt) => (
                    <tr key={receipt.id} className="clickable" onClick={() => setSelected(receipt)}>
                      <td className="mono">{receipt.receiptNumber}</td>
                      <td className="nowrap">{dateTime(receipt.issuedAt)}</td>
                      <td>{receipt.customerId}</td>
                      <td><Badge tone={receipt.paymentMethod === 'card' ? 'info' : 'neutral'}>{receipt.paymentMethod}</Badge></td>
                      <td className="num">{receipt.items.reduce((sum, item) => sum + item.quantity, 0)}</td>
                      <td className="num">{money(receipt.totalMinor, receipt.currency)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </Card>

        <Card title="Look up an order">
          <form className="form-row" onSubmit={lookup}>
            <Field label="Order ID"><input value={orderId} onChange={(event) => setOrderId(event.target.value)} placeholder="UUID" required /></Field>
            <button disabled={busy}>Find</button>
          </form>
          {order && (
            <dl className="details" style={{ marginTop: '1rem' }}>
              <dt>Status</dt><dd><StatusBadge status={order.status} /></dd>
              <dt>Customer</dt><dd>{order.customerId}</dd>
              <dt>Cashier</dt><dd>#{order.employeeId}</dd>
              <dt>Created</dt><dd>{dateTime(order.createdAt)}</dd>
              <dt>Lines</dt><dd>{order.items.map((item) => `${item.quantity} × ${item.productName}`).join(', ')}</dd>
              <dt>Total</dt><dd>{money(order.totalMinor, order.currency)}</dd>
            </dl>
          )}
        </Card>
      </div>

      {selected && (
        <Drawer title={`Receipt ${selected.receiptNumber}`} onClose={() => setSelected(null)}>
          <ReceiptPaper receipt={selected} />
          <button type="button" onClick={() => window.print()}>Print</button>
        </Drawer>
      )}
    </>
  );
}
