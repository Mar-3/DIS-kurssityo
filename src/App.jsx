import { useEffect, useState } from 'react';
import InventoryApp from './InventoryApp.jsx';
import SalesApp from './SalesApp.jsx';
import EmployeesApp from './EmployeesApp.jsx';
import { SESSION_EXPIRED_EVENT } from './auth/session-events.js';

async function request(path, options = {}) {
  const response = await fetch(path, {
    credentials: 'same-origin',
    ...options,
    headers: {
      ...(options.body === undefined ? {} : { 'Content-Type': 'application/json' }),
      ...(options.headers ?? {}),
    },
  });
  const payload = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(payload.error?.message ?? `${response.status} ${response.statusText}`);
  return payload.data;
}

export default function App() {
  const [module, setModule] = useState('sales');
  const [user, setUser] = useState(null);
  const [checkingSession, setCheckingSession] = useState(true);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');

  useEffect(() => {
    let active = true;
    request('/api/employees/session')
      .then((data) => { if (active) setUser(data.user); })
      .catch(() => { if (active) setUser(null); })
      .finally(() => { if (active) setCheckingSession(false); });
    return () => { active = false; };
  }, []);

  useEffect(() => {
    const expireSession = () => {
      setUser(null);
      setMessage('Your session expired. Sign in again to continue.');
    };
    window.addEventListener(SESSION_EXPIRED_EVENT, expireSession);
    return () => window.removeEventListener(SESSION_EXPIRED_EVENT, expireSession);
  }, []);

  async function login(event) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    setBusy(true);
    setMessage('Signing in…');
    try {
      const result = await request('/api/employees/login', {
        method: 'POST',
        body: JSON.stringify({ username: form.get('username'), password: form.get('password') }),
      });
      const session = await request('/api/employees/session');
      setUser(session.user ?? result.user);
      setMessage('');
    } catch (error) {
      setMessage(error.message);
    } finally {
      setBusy(false);
    }
  }

  async function logout() {
    setBusy(true);
    try {
      await request('/api/employees/logout', { method: 'POST' });
    } catch (error) {
      setMessage(error.message);
    } finally {
      setUser(null);
      setBusy(false);
    }
  }

  if (checkingSession) {
    return <main><p role="status">Checking your session…</p></main>;
  }

  if (!user) {
    return (
      <main className="shared-login">
        <header>
          <p>BEAN COUNTER</p>
          <h1>Sign in</h1>
          <p>Use your employee account to access Sales, Inventory, and Employees.</p>
        </header>
        <form onSubmit={login}>
          <label>Username <input name="username" autoComplete="username" required /></label>
          <label>Password <input name="password" type="password" autoComplete="current-password" required /></label>
          <button type="submit" disabled={busy}>{busy ? 'Signing in…' : 'Sign in'}</button>
        </form>
        <p role="status">{message}</p>
        <p>Development demo accounts: <code>admin1</code>, <code>manager1</code>, <code>warehouse1</code>, <code>cashier1</code>, or <code>support1</code> · password <code>pass123</code>.</p>
      </main>
    );
  }

  const modules = [
    { id: 'sales', label: 'Sales', permissionPrefix: 'sales.' },
    { id: 'inventory', label: 'Inventory', permissionPrefix: 'inventory.' },
    { id: 'employees', label: 'Employees', permissionPrefix: 'employees.' },
  ].filter(({ permissionPrefix }) => (user.permissions ?? []).some((permission) => permission.startsWith(permissionPrefix)));
  const activeModule = modules.find(({ id }) => id === module)?.id ?? modules[0]?.id;

  return (
    <>
      <header className="app-header">
        <div><p>BEAN COUNTER</p><strong>{user.username}</strong> · {user.role}</div>
        <button type="button" onClick={logout} disabled={busy}>Sign out</button>
      </header>
      <nav className="module-nav" aria-label="Modules">
        {modules.map(({ id, label }) => <button key={id} type="button" aria-pressed={activeModule === id} onClick={() => setModule(id)}>{label}</button>)}
      </nav>
      {activeModule === 'sales' && <SalesApp />}
      {activeModule === 'inventory' && <InventoryApp />}
      {activeModule === 'employees' && <EmployeesApp user={user} />}
      {modules.length === 0 && <main><p>Your account has no module permissions assigned.</p></main>}
    </>
  );
}
