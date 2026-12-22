-- Expand field_visits.status for Sales Agent visit tracking while keeping
-- legacy collector values Pending / Completed.

ALTER TABLE field_visits DROP CONSTRAINT IF EXISTS field_visits_status_check;

ALTER TABLE field_visits
  ADD CONSTRAINT field_visits_status_check
  CHECK (status IN (
    'Pending',
    'Pending Visit',
    'Scheduled',
    'In Progress',
    'Visited',
    'Follow-up Required',
    'Unsuccessful Visit',
    'Completed',
    'Cancelled'
  ));
