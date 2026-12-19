import { dateTime, money } from '../lib/api.js';

export function ReceiptPaper({ receipt }) {
  return (
    <div className="receipt-paper">
      <div className="center"><strong>BEAN COUNTER</strong></div>
      <div className="center">Receipt {receipt.receiptNumber}</div>
      <div className="center">{dateTime(receipt.issuedAt)}</div>
      <hr />
      {receipt.items.map((item) => (
        <div key={item.productEan}>
          <div>{item.productName}</div>
          <div className="line"><span>{item.quantity} × {money(item.unitPriceMinor, receipt.currency)}</span><span>{money(item.lineTotalMinor, receipt.currency)}</span></div>
        </div>
      ))}
      <hr />
      <div className="line"><strong>TOTAL</strong><strong>{money(receipt.totalMinor, receipt.currency)}</strong></div>
      <div className="line"><span>Payment</span><span>{receipt.paymentMethod}</span></div>
      <div className="line"><span>Cashier</span><span>#{receipt.employeeId}</span></div>
      <div className="line"><span>Customer</span><span>{receipt.customerId}</span></div>
      <div className="line"><span>Order</span><span>{receipt.orderId.slice(0, 8)}</span></div>
    </div>
  );
}
