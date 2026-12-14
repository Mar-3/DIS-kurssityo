import { primaryPool } from '../db';

export interface AuditInput {
  userId: number | null;
  action: string;
  targetModule: 'Employees' | 'Sales' | 'Inventory';
  details?: Record<string, unknown>;
  success: boolean;
}

/**
 * Records an auditable event into the Employees primary database.
 * Can be imported and called by Sales and Inventory modules to maintain traceability.
 *
 * @param entry - Object containing userId, action name, targetModule, optional JSON details, and success flag.
 * @returns Promise resolving to the newly created audit log ID.
 */
export async function logAudit(entry: AuditInput): Promise<number> {
  const query = `
    INSERT INTO audit_logs (user_id, action, target_module, details, success)
    VALUES ($1, $2, $3, $4, $5)
    RETURNING id;
  `;
  const values = [
    entry.userId,
    entry.action,
    entry.targetModule,
    entry.details ? JSON.stringify(entry.details) : null,
    entry.success,
  ];

  const result = await primaryPool.query(query, values);
  return result.rows[0].id;
}