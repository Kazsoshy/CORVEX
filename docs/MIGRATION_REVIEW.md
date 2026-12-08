# Migration review checklist

## Current change: `110_rename_inventory_staff_display.sql`

### 1. Search first

- [x] Role already exists as `inventory_staff` (seed + app ROLE_SETS / warehouse shell)
- [x] Display mismatch only: DB `role_name` was "Inventory Staff" while UI shell / mock data use "Warehouse Staff"
- [x] Does not create a parallel role or identity table

### 2. Justify

- [x] Employees / User Management role filter and forms show API `role_name`; operators look for Warehouse Staff
- [x] Unique `110_` prefix; registered in `run_migrations.js`
- [x] Non-destructive (`UPDATE` display name only; slug unchanged)

### 3. Safety

- [x] No DROP / TRUNCATE / mass DELETE
- [x] Idempotent via `role_name IS DISTINCT FROM 'Warehouse Staff'`

### 4. Verify

- [x] `npm run check:migrations`
- [x] Local migrate smoke (`110_rename_inventory_staff_display.sql` applied)
- [ ] No production execution without separate approval
