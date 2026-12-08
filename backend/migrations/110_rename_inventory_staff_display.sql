-- Align inventory_staff display name with app shell / manuscript Warehouse Personnel wording.
-- Slug stays inventory_staff (implementation alias). Non-destructive rename only.

UPDATE roles
SET role_name = 'Warehouse Staff',
    updated_at = NOW()
WHERE slug = 'inventory_staff'
  AND role_name IS DISTINCT FROM 'Warehouse Staff';
