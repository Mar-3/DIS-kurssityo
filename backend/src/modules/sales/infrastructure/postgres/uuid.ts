/** Sales IDs are UUIDs; anything else cannot exist and is treated as not found instead of reaching PostgreSQL. */
export function isUuid(value: string): boolean {
  return /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(value);
}
