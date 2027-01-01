import { EmptyState } from './EmptyState';
import { LoadingState } from './LoadingState';
import { Pagination } from './Pagination';

/**
 * Shared customer-list chrome used by Collector, Sales, Branch Manager, and OM.
 * Role pages supply their own filters, columns, row cells, and RowActionMenu items.
 */
export function CustomerListShell({
  title = 'Customers',
  count,
  subtitle,
  headerActions = null,
  filters = null,
  toolbarActions = null,
  extras = null,
  aboveTable = null,
  loading = false,
  loadingMessage = 'Loading customers...',
  hasRows = false,
  tableHead = null,
  children = null,
  pagination = null,
  emptyTitle = 'No customers found',
  emptyDescription = 'Adjust your search or filters.',
  emptyActionLabel = 'Clear filters',
  onEmptyAction = null,
  className = '',
  embedded = false,
}) {
  if (loading && !hasRows) {
    return <LoadingState message={loadingMessage} />;
  }

  return (
    <div className={embedded ? undefined : 'page'}>
      <section className={`panel content-panel relative overflow-hidden ${className}`.trim()}>
        <div className="list-section-header">
          <div>
            <h3>
              {title}
              {count != null ? (
                <span className="text-ink/70">
                  {' '}
                  (
                  {count}
                  )
                </span>
              ) : null}
            </h3>
            {subtitle ? (
              <p className="muted" style={{ marginTop: 4, marginBottom: 0 }}>
                {subtitle}
              </p>
            ) : null}
          </div>
          {headerActions}
        </div>

        {(filters || toolbarActions) ? (
          <div className="list-section-toolbar">
            {filters ? (
              <div className="list-section-controls">
                {filters}
              </div>
            ) : null}
            {toolbarActions ? (
              <div className="list-section-actions">
                {toolbarActions}
              </div>
            ) : null}
          </div>
        ) : null}

        {extras}
        {aboveTable}

        {hasRows ? (
          <>
            <div className="corvex-table-wrapper">
              <table className="corvex-table">
                <thead>{tableHead}</thead>
                <tbody>{children}</tbody>
              </table>
            </div>
            {pagination ? <Pagination {...pagination} /> : null}
          </>
        ) : (
          <EmptyState
            title={emptyTitle}
            description={emptyDescription}
            actionLabel={onEmptyAction ? emptyActionLabel : undefined}
            onAction={onEmptyAction || undefined}
          />
        )}
      </section>
    </div>
  );
}
