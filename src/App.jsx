import { useCallback, useEffect, useState } from 'react';
import logo from '../assets/Logo Light.svg';
import logoDark from '../assets/Logo Dark.svg';
import { SESSION_EXPIRED_EVENT } from './auth/session-events.js';
import { api, hasPermission } from './lib/api.js';
import { ToastProvider, useNotify } from './lib/ui.jsx';
import CheckoutPage from './sales/CheckoutPage.jsx';
import SalesReceiptsPage from './sales/SalesReceiptsPage.jsx';
import ProductsPage from './inventory/ProductsPage.jsx';
import ReceivingPage from './inventory/ReceivingPage.jsx';
import SupplyOrdersPage from './inventory/SupplyOrdersPage.jsx';
import SuppliersPage from './inventory/SuppliersPage.jsx';
import LocationsPage from './inventory/LocationsPage.jsx';
import ReorderPage from './inventory/ReorderPage.jsx';
import BillingPage from './inventory/BillingPage.jsx';
import EmployeesPage from './employees/EmployeesPage.jsx';
import AuditLogPage from './employees/AuditLogPage.jsx';

/** Every page, the module it belongs to, and the permission that unlocks it. */
const pages = [
  { id: 'checkout', section: 'Sales', label: 'Checkout', permission: 'sales.carts.manage', component: CheckoutPage },
  { id: 'sales-receipts', section: 'Sales', label: 'Sales receipts', permission: 'sales.receipts.read', component: SalesReceiptsPage },
  { id: 'products', section: 'Inventory', label: 'Products & stock', permission: 'inventory.products.read', component: ProductsPage },
  { id: 'receiving', section: 'Inventory', label: 'Receive delivery', permission: 'inventory.receiving.process', component: ReceivingPage },
  { id: 'supply-orders', section: 'Inventory', label: 'Supply orders', permission: 'inventory.orders.manage', component: SupplyOrdersPage },
  { id: 'reorder', section: 'Inventory', label: 'Reorder list', permission: 'inventory.reorder.read', component: ReorderPage },
  { id: 'suppliers', section: 'Inventory', label: 'Suppliers', permission: 'inventory.suppliers.manage', component: SuppliersPage },
  { id: 'locations', section: 'Inventory', label: 'Locations', permission: 'inventory.products.read', component: LocationsPage },
  { id: 'billing', section: 'Inventory', label: 'Receipts & billing', permission: 'inventory.receipts.read', component: BillingPage },
  { id: 'employees', section: 'Employees', label: 'Employees', permission: 'employees.accounts.manage', component: EmployeesPage },
  { id: 'audit', section: 'Employees', label: 'Audit log', permission: 'employees.audit.read', component: AuditLogPage },
];

const demoAccounts = [
  ['admin1', 'Database Administrator'],
  ['manager1', 'Sales Manager'],
  ['warehouse1', 'Warehouse employee'],
  ['cashier1', 'Cashier'],
  ['support1', 'Customer Support'],
];

function currentHash() {
  return window.location.hash.replace(/^#\/?/, '');
}

function Login({ onSignedIn, initialMessage }) {
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [message, setMessage] = useState(initialMessage);
  const [busy, setBusy] = useState(false);

  async function signIn(event) {
    event.preventDefault();
    setBusy(true);
    setMessage('');
    try {
      await api('/employees/login', { method: 'POST', body: { username, password } });
      const session = await api('/employees/session');
      onSignedIn(session.user);
    } catch (error) {
      setMessage(error.status === 404 ? 'Sign-in is disabled. Start the server with EMPLOYEES_DEMO_MODE=true (npm run dev:integration).' : error.message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <main className="login">
      <form className="login-card" onSubmit={signIn}>
        <div className="brand"><img src={logoDark} alt="" /> BEAN COUNTER</div>
        <div>
          <h1>Sign in</h1>
          <p className="muted">Grocery store management: sales, inventory and employees.</p>
        </div>
        <label className="field"><span className="field-label">Username</span>
          <input value={username} onChange={(event) => setUsername(event.target.value)} autoComplete="username" required autoFocus />
        </label>
        <label className="field"><span className="field-label">Password</span>
          <input type="password" value={password} onChange={(event) => setPassword(event.target.value)} autoComplete="current-password" required />
        </label>
        {message && <div className="notice danger" role="alert">{message}</div>}
        <button className="primary large" disabled={busy}>{busy ? 'Signing in…' : 'Sign in'}</button>
        <div>
          <p className="faint" style={{ marginBottom: '0.45rem' }}>Demo accounts (password <code>pass123</code>)</p>
          <div className="demo-accounts">
            {demoAccounts.map(([name, role]) => (
              <button type="button" key={name} onClick={() => { setUsername(name); setPassword('pass123'); }}>
                {name}<small>{role}</small>
              </button>
            ))}
          </div>
        </div>
      </form>
    </main>
  );
}

function Shell({ user, onSignOut }) {
  const notify = useNotify();
  const allowed = pages.filter((page) => hasPermission(user, page.permission));
  const [pageId, setPageId] = useState(() => currentHash());
  const page = allowed.find(({ id }) => id === pageId) ?? allowed[0];

  useEffect(() => {
    const onHash = () => setPageId(currentHash());
    window.addEventListener('hashchange', onHash);
    return () => window.removeEventListener('hashchange', onHash);
  }, []);

  const navigate = useCallback((id) => {
    window.location.hash = `/${id}`;
    setPageId(id);
  }, []);

  async function signOut() {
    try {
      await api('/employees/logout', { method: 'POST' });
    } catch (error) {
      notify(error.message, 'error');
    }
    onSignOut();
  }

  const sections = [...new Set(allowed.map(({ section }) => section))];
  const Page = page?.component;

  return (
    <div className="shell">
      <aside className="sidebar">
        <div className="brand"><img src={logo} alt="" /> BEAN COUNTER</div>
        <nav className="nav" aria-label="Main">
          {sections.map((section) => (
            <div key={section} className="nav">
              <div className="nav-section">{section}</div>
              {allowed.filter((item) => item.section === section).map((item) => (
                <button key={item.id} type="button" className={item.id === page?.id ? 'active' : ''} aria-current={item.id === page?.id ? 'page' : undefined} onClick={() => navigate(item.id)}>
                  {item.label}
                </button>
              ))}
            </div>
          ))}
        </nav>
        <div className="sidebar-footer">
          <strong>{user.username}</strong>
          <span>{user.role} · #{user.employeeId}</span>
          <button type="button" onClick={signOut}>Sign out</button>
        </div>
      </aside>
      <main className="content">
        {Page
          ? <Page key={page.id} user={user} navigate={navigate} />
          : <div className="notice warning">Your role has no module permissions. Ask an administrator to assign a role.</div>}
      </main>
    </div>
  );
}

function AppRoot() {
  const [user, setUser] = useState(null);
  const [checking, setChecking] = useState(true);
  const [message, setMessage] = useState('');

  useEffect(() => {
    let active = true;
    api('/employees/session')
      .then((data) => { if (active) setUser(data.user); })
      .catch(() => { if (active) setUser(null); })
      .finally(() => { if (active) setChecking(false); });
    const expire = () => {
      setUser(null);
      setMessage('Your session expired. Sign in again to continue.');
    };
    window.addEventListener(SESSION_EXPIRED_EVENT, expire);
    return () => {
      active = false;
      window.removeEventListener(SESSION_EXPIRED_EVENT, expire);
    };
  }, []);

  if (checking) return <main className="login"><p style={{ color: '#fff' }}>Checking your session…</p></main>;
  if (!user) return <Login onSignedIn={(signedIn) => { setUser(signedIn); setMessage(''); }} initialMessage={message} />;
  return <Shell user={user} onSignOut={() => setUser(null)} />;
}

export default function App() {
  return (
    <ToastProvider>
      <AppRoot />
    </ToastProvider>
  );
}
