import { useState } from 'react';
import InventoryApp from './InventoryApp.jsx';
import SalesApp from './SalesApp.jsx';
import EmployeesApp from './EmployeesApp.jsx';

export default function App() {
  const [module, setModule] = useState('sales');
  return (
    <>
      <nav className="module-nav" aria-label="Modules">
        <button type="button" aria-pressed={module === 'sales'} onClick={() => setModule('sales')}>Sales</button>
        <button type="button" aria-pressed={module === 'inventory'} onClick={() => setModule('inventory')}>Inventory</button>
        <button type="button" aria-pressed={module === 'employees'} onClick={() => setModule('employees')}>Employees</button>
      </nav>
      {module === 'sales' && <SalesApp />}
      {module === 'inventory' && <InventoryApp />}
      {module === 'employees' && <EmployeesApp />}
    </>
  );
}
