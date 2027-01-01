/**
 * Read-only inventory analysis for Branch Manager and Operating Manager.
 * Stock bands reuse inventoryHealth. Sales use Confirmed invoices only.
 * This module never writes stock, restocks, or transfers.
 */
import { STOCK_STATUS_CASE_SQL_BI } from './inventoryHealth.js';
import { sellThroughRate } from './branchReports.js';
import { openTransferFlowJoinSql } from './inventoryDocuments.js';

const LIST_LIMIT = 10;

export const ANALYSIS_NOTES = {
  stockAsOf: 'On-hand quantity and stock status are current branch_inventory values.',
  salesPeriod: 'Units sold and buyer volume use Confirmed invoice lines in the selected dates.',
  movementPeriod: 'Stock-in and stock-out rows come from stock_movements in the selected dates.',
  sellThrough: 'CORVEX sell-through = units sold / (units sold + units on hand). Retail sell-through usually uses units received, which this screen does not substitute.',
  turnover: 'Unit turnover = units sold in the period / current units on hand. Product cost is not recorded, so no cost-based turnover is calculated.',
  outOfStockShare: 'Out-of-stock share = out-of-stock SKU rows / SKU rows in this filter.',
  countAccuracy: 'Stock count accuracy = completed count lines with no variance / completed count lines in this period.',
  slowMoving: 'Internal CORVEX rule for this screen: slow-moving means on-hand stock whose days of cover exceed the selected period. Non-moving means on-hand stock with zero Confirmed sales in the period. These are not universal industry cutoffs.',
  excess: 'Possible excess on this screen means on-hand stock with no Confirmed sales in the selected period. No overstock percentage is applied.',
  abc: 'ABC classes use typical ASCM display bands on Confirmed sales revenue: A until cumulative share reaches 70%, B until 90%, C the rest. ASCM describes typical ranges, not a CORVEX policy.',
  replenishment: 'Immediate replenishment uses existing CORVEX bands: Out of Stock, or Critical Stock at or below 30% of reorder level.',
  questions: 'Answers are calculated from the same scoped records as the tables. They do not change inventory.',
};

function money(value) {
  return Math.round((Number(value) || 0) * 100) / 100;
}

function int(value) {
  return Number(value) || 0;
}

function sharePct(part, whole) {
  return whole > 0 ? Math.round((part / whole) * 1000) / 10 : null;
}

export function inclusiveDayCount(start, end) {
  const from = Date.parse(`${start}T00:00:00Z`);
  const to = Date.parse(`${end}T00:00:00Z`);
  if (!Number.isFinite(from) || !Number.isFinite(to) || to < from) return 0;
  return Math.round((to - from) / 86400000) + 1;
}

export function daysOfCover(onHand, unitsSold, dayCount) {
  const stock = Number(onHand) || 0;
  const sold = Number(unitsSold) || 0;
  const days = Number(dayCount) || 0;
  if (sold <= 0 || days <= 0) return null;
  return Math.round((stock / (sold / days)) * 10) / 10;
}

export function unitSalesToOnHand(unitsSold, onHand) {
  const sold = Number(unitsSold) || 0;
  const stock = Number(onHand) || 0;
  if (stock <= 0) return null;
  return Math.round((sold / stock) * 1000) / 1000;
}

export function assignAbcClasses(rows) {
  const ranked = [...(rows || [])]
    .filter((row) => (Number(row.revenue) || 0) > 0)
    .sort((a, b) => (Number(b.revenue) || 0) - (Number(a.revenue) || 0)
      || String(a.product_name || '').localeCompare(String(b.product_name || '')));
  const total = ranked.reduce((sum, row) => sum + (Number(row.revenue) || 0), 0);
  let cumulative = 0;
  return ranked.map((row) => {
    const previousShare = total > 0 ? cumulative / total : 0;
    cumulative += Number(row.revenue) || 0;
    const cumulativeSharePct = total > 0 ? Math.round((cumulative / total) * 1000) / 10 : 0;
    let abcClass = 'C';
    if (previousShare < 0.7) abcClass = 'A';
    else if (previousShare < 0.9) abcClass = 'B';
    return {
      ...row,
      revenue: money(row.revenue),
      cumulativeSharePct,
      abcClass,
    };
  });
}

export function movementPace({ availableStock, unitsSold, dayCount }) {
  const onHand = Number(availableStock) || 0;
  const sold = Number(unitsSold) || 0;
  if (onHand > 0 && sold <= 0) return 'non_moving';
  const cover = daysOfCover(onHand, sold, dayCount);
  if (onHand > 0 && cover != null && cover > dayCount) return 'slow_moving';
  if (sold > 0) return 'moving';
  return 'no_stock';
}

function productKey(branchId, productId) {
  return `${branchId == null ? 'none' : branchId}:${productId}`;
}

function matchesText(row, search) {
  if (!search) return true;
  const q = search.toLowerCase();
  return [row.product_name, row.sku, row.category, row.branchName]
    .some((value) => String(value || '').toLowerCase().includes(q));
}

function rowView(row, dayCount) {
  const availableStock = int(row.available_stock);
  const unitsSold = int(row.unitsSold);
  return {
    productId: String(row.product_id),
    product_name: row.product_name,
    sku: row.sku,
    category: row.category,
    branchId: row.branch_id == null ? null : String(row.branch_id),
    branchName: row.branch_name || 'Unassigned',
    available_stock: availableStock,
    reserved: int(row.reserved),
    available: Math.max(0, availableStock - int(row.reserved)),
    inTransit: int(row.in_transit),
    reorder_level: int(row.reorder_level),
    status: row.status,
    unitsSold,
    revenue: money(row.revenue),
    daysOfCover: daysOfCover(availableStock, unitsSold, dayCount),
    unitSalesToOnHand: unitSalesToOnHand(unitsSold, availableStock),
    pace: movementPace({ availableStock, unitsSold, dayCount }),
  };
}

function take(rows, limit = LIST_LIMIT) {
  return rows.slice(0, limit);
}

function buildRecommendations({ availability, lowestStock, nonMoving, demandGaps, byBranch, orgWide }) {
  const items = [];
  if (availability.outOfStock > 0 || availability.critical > 0) {
    const names = lowestStock
      .filter((row) => row.status === 'Out of Stock' || row.status === 'Critical Stock')
      .slice(0, 3)
      .map((row) => `${row.product_name} (${row.branchName})`);
    items.push({
      id: 'replenish-now',
      title: 'Replenish out-of-stock and critical items first',
      detail: names.length
        ? `${availability.outOfStock} out of stock and ${availability.critical} critical. Examples: ${names.join(', ')}.`
        : `${availability.outOfStock} out of stock and ${availability.critical} critical.`,
    });
  }
  if (availability.low > 0) {
    items.push({
      id: 'watch-low',
      title: 'Plan replenishment for low stock',
      detail: `${availability.low} SKU${availability.low === 1 ? '' : 's'} ${availability.low === 1 ? 'is' : 'are'} at or below reorder level and above the critical band.`,
    });
  }
  if (demandGaps.length) {
    const top = demandGaps[0];
    items.push({
      id: 'demand-gap',
      title: 'Check products whose period sales exceed remaining stock',
      detail: `${top.product_name} sold ${top.unitsSold} and has ${top.available_stock} left at ${top.branchName}.`,
    });
  }
  if (nonMoving.length) {
    items.push({
      id: 'review-non-moving',
      title: 'Review on-hand stock with no sales in this period',
      detail: `${nonMoving.length} stocked SKU${nonMoving.length === 1 ? '' : 's'} had no Confirmed sales in the selected dates. Consider a transfer only after checking demand at the receiving branch.`,
    });
  }
  if (orgWide && byBranch.length) {
    const short = byBranch.filter((row) => row.outOfStock > 0 || row.critical > 0);
    const idle = byBranch.filter((row) => row.nonMoving > 0);
    if (short.length) {
      items.push({
        id: 'branch-shortage',
        title: 'Compare branch shortages before requesting stock',
        detail: `${short.map((row) => row.branchName).join(', ')} ${short.length === 1 ? 'has' : 'have'} out-of-stock or critical SKUs.`,
      });
    }
    if (idle.length && short.length) {
      items.push({
        id: 'branch-redistribute',
        title: 'Look for redistribution where one branch is idle and another is short',
        detail: `${idle.map((row) => row.branchName).join(', ')} ${idle.length === 1 ? 'holds' : 'hold'} stock with no sales in this period.`,
      });
    }
  }
  if (!items.length) {
    items.push({
      id: 'no-alert',
      title: 'No replenishment alert from current bands',
      detail: 'No out-of-stock, critical, low-stock, demand-gap, or non-moving rows matched this filter.',
    });
  }
  return items;
}

function answerQuestions(payload) {
  const lowest = payload.lowestStock[0];
  const highest = payload.highestSelling[0];
  const slow = payload.slowMoving.length + payload.nonMoving.length;
  const replenish = payload.availability.outOfStock + payload.availability.critical;
  const shortBranches = (payload.byBranch || []).filter((row) => row.outOfStock > 0 || row.critical > 0);
  const idleBranches = (payload.byBranch || []).filter((row) => row.nonMoving > 0);

  return [
    {
      id: 'lowest',
      question: 'Which products have the lowest available inventory?',
      answer: lowest
        ? `${lowest.product_name} at ${lowest.branchName} has ${lowest.available_stock} on hand (${lowest.status}).`
        : 'No stock rows match the current filters.',
    },
    {
      id: 'highest',
      question: 'What are our highest-selling products?',
      answer: highest
        ? `${highest.product_name} sold ${highest.unitsSold} units at ${highest.branchName} in this period.`
        : 'No Confirmed sales match the current filters.',
    },
    {
      id: 'slow',
      question: 'Which products are considered slow-moving?',
      answer: slow
        ? `${payload.nonMoving.length} non-moving and ${payload.slowMoving.length} slow-moving stocked SKUs match the internal rules for this period.`
        : 'No slow-moving or non-moving stocked SKUs match the current filters.',
    },
    {
      id: 'replenish',
      question: 'Which products require immediate replenishment?',
      answer: replenish
        ? `${payload.availability.outOfStock} out of stock and ${payload.availability.critical} critical under the current CORVEX bands.`
        : 'No out-of-stock or critical SKUs match the current filters.',
    },
    {
      id: 'levels',
      question: 'Are we maintaining appropriate inventory levels?',
      answer: `${payload.availability.sufficient} sufficient, ${payload.availability.low} low, ${payload.availability.critical} critical, ${payload.availability.outOfStock} out of stock. ${payload.availability.possibleExcess} stocked SKUs had no Confirmed sales in this period.`,
    },
    {
      id: 'branches',
      question: 'Which branches have excessive or insufficient inventory?',
      answer: payload.orgWide
        ? `${shortBranches.length ? shortBranches.map((row) => row.branchName).join(', ') : 'No branch'} ${shortBranches.length === 1 ? 'has' : 'have'} shortage alerts. ${idleBranches.length ? idleBranches.map((row) => row.branchName).join(', ') : 'No branch'} ${idleBranches.length === 1 ? 'has' : 'have'} non-moving stock.`
        : 'Branch comparison is available to the Operating Manager across authorized branches.',
    },
    {
      id: 'priority',
      question: 'What inventory management improvements should we prioritize?',
      answer: payload.recommendations.map((item) => item.title).join(' '),
    },
  ];
}

export async function loadInventoryAnalysis(pool, {
  resolved,
  branchScoped,
  bid,
  category = '',
  search = '',
  includeBuyers = true,
}) {
  const dayCount = inclusiveDayCount(resolved.start, resolved.end);
  const categoryName = String(category || '').trim();
  const searchText = String(search || '').trim();
  const stockParams = [];
  const stockWhere = [`COALESCE(p.status, 'Active') = 'Active'`];
  if (branchScoped && bid != null) {
    stockParams.push(bid);
    stockWhere.push(`bi.branch_id = $${stockParams.length}`);
  }
  if (categoryName && categoryName !== 'All') {
    stockParams.push(categoryName);
    stockWhere.push(`COALESCE(pc.category_name, 'Uncategorized') = $${stockParams.length}`);
  }

  const salesParams = [resolved.start, resolved.end];
  const salesWhere = [
    `si.status = 'Confirmed'`,
    `si.invoices_date >= $1::date`,
    `si.invoices_date <= $2::date`,
  ];
  if (branchScoped && bid != null) {
    salesParams.push(bid);
    salesWhere.push(`c.branch_id = $${salesParams.length}`);
  }
  if (categoryName && categoryName !== 'All') {
    salesParams.push(categoryName);
    salesWhere.push(`COALESCE(pc.category_name, 'Uncategorized') = $${salesParams.length}`);
  }
  if (searchText) {
    salesParams.push(`%${searchText}%`);
    salesWhere.push(`(p.name ILIKE $${salesParams.length} OR p.sku ILIKE $${salesParams.length} OR b.name ILIKE $${salesParams.length})`);
  }

  const moveParams = [resolved.start, resolved.end];
  const moveWhere = [
    `sm.movement_date::date >= $1::date`,
    `sm.movement_date::date <= $2::date`,
  ];
  if (branchScoped && bid != null) {
    moveParams.push(bid);
    moveWhere.push(`sm.branch_id = $${moveParams.length}`);
  }
  if (categoryName && categoryName !== 'All') {
    moveParams.push(categoryName);
    moveWhere.push(`COALESCE(pc.category_name, 'Uncategorized') = $${moveParams.length}`);
  }
  if (searchText) {
    moveParams.push(`%${searchText}%`);
    moveWhere.push(`(p.name ILIKE $${moveParams.length} OR p.sku ILIKE $${moveParams.length})`);
  }

  const countWhere = [
    `h.status = 'Completed'`,
    `COALESCE(h.approved_at, h.created_at)::date >= $1::date`,
    `COALESCE(h.approved_at, h.created_at)::date <= $2::date`,
    ...moveWhere.slice(2).map((clause) => clause.replace('sm.branch_id', 'h.branch_id')),
  ];

  const [stockResult, salesResult, buyerResult, moveResult, weekResult, categoryResult, countResult] = await Promise.all([
    pool.query(
      `SELECT bi.branch_id, b.name AS branch_name, bi.product_id, p.name AS product_name, p.sku,
              COALESCE(pc.category_name, 'Uncategorized') AS category,
              bi.available_stock, bi.reorder_level,
              COALESCE(flow.reserved, 0)::int AS reserved,
              COALESCE(flow.in_transit, 0)::int AS in_transit,
              (${STOCK_STATUS_CASE_SQL_BI}) AS status
       FROM branch_inventory bi
       JOIN branches b ON b.id = bi.branch_id
       JOIN products p ON p.id = bi.product_id
       LEFT JOIN product_categories pc ON pc.category_id = p.category_id
       ${openTransferFlowJoinSql({ branchColumn: 'bi.branch_id', productColumn: 'bi.product_id' })}
       WHERE ${stockWhere.join(' AND ')}`,
      stockParams,
    ),
    pool.query(
      `SELECT c.branch_id, b.name AS branch_name, p.id AS product_id, p.name AS product_name, p.sku,
              COALESCE(pc.category_name, 'Uncategorized') AS category,
              COALESCE(SUM(sii.quantity), 0)::int AS units_sold,
              COALESCE(SUM(sii.line_total), 0)::float AS revenue
       FROM sales_invoice_items sii
       JOIN sales_invoices si ON si.sales_invoices_id = sii.invoices_id
       JOIN customers c ON c.customer_id = si.customer_id
       LEFT JOIN branches b ON b.id = c.branch_id
       JOIN products p ON p.id = sii.product_id
       LEFT JOIN product_categories pc ON pc.category_id = p.category_id
       WHERE ${salesWhere.join(' AND ')}
       GROUP BY c.branch_id, b.name, p.id, p.name, p.sku, pc.category_name`,
      salesParams,
    ),
    !includeBuyers ? { rows: [] } : pool.query(
      `SELECT c.customer_id,
              COALESCE(NULLIF(TRIM(CONCAT_WS(' ', c.first_name, c.middle_name, c.last_name)), ''), 'Customer') AS customer_name,
              c.branch_id,
              b.name AS branch_name,
              COALESCE(SUM(sii.quantity), 0)::int AS units_bought,
              COALESCE(SUM(sii.line_total), 0)::float AS revenue,
              COUNT(DISTINCT si.sales_invoices_id)::int AS invoices
       FROM sales_invoice_items sii
       JOIN sales_invoices si ON si.sales_invoices_id = sii.invoices_id
       JOIN customers c ON c.customer_id = si.customer_id
       LEFT JOIN branches b ON b.id = c.branch_id
       JOIN products p ON p.id = sii.product_id
       LEFT JOIN product_categories pc ON pc.category_id = p.category_id
       WHERE ${salesWhere.join(' AND ')}
       GROUP BY c.customer_id, c.first_name, c.middle_name, c.last_name, c.branch_id, b.name`,
      salesParams,
    ),
    pool.query(
      `SELECT sm.type,
              COUNT(*)::int AS rows,
              COALESCE(SUM(sm.quantity), 0)::int AS quantity
       FROM stock_movements sm
       JOIN products p ON p.id = sm.product_id
       LEFT JOIN product_categories pc ON pc.category_id = p.category_id
       WHERE ${moveWhere.join(' AND ')}
       GROUP BY sm.type
       ORDER BY sm.type`,
      moveParams,
    ),
    pool.query(
      `SELECT to_char(date_trunc('week', si.invoices_date)::date, 'YYYY-MM-DD') AS week_start,
              COALESCE(SUM(sii.quantity), 0)::int AS units_sold
       FROM sales_invoice_items sii
       JOIN sales_invoices si ON si.sales_invoices_id = sii.invoices_id
       JOIN customers c ON c.customer_id = si.customer_id
       LEFT JOIN branches b ON b.id = c.branch_id
       JOIN products p ON p.id = sii.product_id
       LEFT JOIN product_categories pc ON pc.category_id = p.category_id
       WHERE ${salesWhere.join(' AND ')}
       GROUP BY 1
       ORDER BY 1`,
      salesParams,
    ),
    pool.query(
      `SELECT DISTINCT COALESCE(pc.category_name, 'Uncategorized') AS category_name
       FROM branch_inventory bi
       JOIN products p ON p.id = bi.product_id
       LEFT JOIN product_categories pc ON pc.category_id = p.category_id
       WHERE COALESCE(p.status, 'Active') = 'Active'
         ${branchScoped && bid != null ? 'AND bi.branch_id = $1' : ''}
       ORDER BY 1`,
      branchScoped && bid != null ? [bid] : [],
    ),
    pool.query(
      `SELECT COUNT(*)::int AS counted,
              COUNT(*) FILTER (WHERE COALESCE(l.variance, l.physical_quantity - l.system_quantity, 0) = 0)::int AS matched
       FROM stock_count_lines l
       JOIN stock_count_headers h ON h.count_id = l.count_id
       JOIN products p ON p.id = l.product_id
       LEFT JOIN product_categories pc ON pc.category_id = p.category_id
       WHERE ${countWhere.join(' AND ')}`,
      moveParams,
    ),
  ]);

  const salesByKey = new Map(
    salesResult.rows.map((row) => [
      productKey(row.branch_id, row.product_id),
      { unitsSold: int(row.units_sold), revenue: money(row.revenue) },
    ]),
  );

  const merged = stockResult.rows.map((row) => {
    const sold = salesByKey.get(productKey(row.branch_id, row.product_id)) || { unitsSold: 0, revenue: 0 };
    return rowView({ ...row, ...sold }, dayCount);
  });

  for (const sale of salesResult.rows) {
    const key = productKey(sale.branch_id, sale.product_id);
    if (merged.some((row) => productKey(row.branchId, row.productId) === key)) continue;
    merged.push(rowView({
      branch_id: sale.branch_id,
      branch_name: sale.branch_name,
      product_id: sale.product_id,
      product_name: sale.product_name,
      sku: sale.sku,
      category: sale.category,
      available_stock: 0,
      reorder_level: 0,
      status: 'Out of Stock',
      unitsSold: sale.units_sold,
      revenue: sale.revenue,
    }, dayCount));
  }

  const visible = merged.filter((row) => matchesText(row, searchText));
  const availability = {
    skuCount: visible.length,
    unitsOnHand: visible.reduce((sum, row) => sum + row.available_stock, 0),
    sufficient: visible.filter((row) => row.status === 'Sufficient').length,
    low: visible.filter((row) => row.status === 'Low Stock').length,
    critical: visible.filter((row) => row.status === 'Critical Stock').length,
    outOfStock: visible.filter((row) => row.status === 'Out of Stock').length,
    approachingReorder: visible.filter((row) => row.status === 'Low Stock' || row.status === 'Critical Stock').length,
    possibleExcess: visible.filter((row) => row.pace === 'non_moving').length,
    unitsSold: visible.reduce((sum, row) => sum + row.unitsSold, 0),
  };
  availability.sellThroughPct = sellThroughRate(availability.unitsSold, availability.unitsOnHand);
  availability.unitSalesToOnHand = unitSalesToOnHand(availability.unitsSold, availability.unitsOnHand);
  availability.reserved = visible.reduce((sum, row) => sum + row.reserved, 0);
  availability.available = visible.reduce((sum, row) => sum + row.available, 0);
  availability.inTransit = visible.reduce((sum, row) => sum + row.inTransit, 0);
  availability.outOfStockSharePct = sharePct(availability.outOfStock, availability.skuCount);
  const counted = int(countResult.rows[0]?.counted);
  const matched = int(countResult.rows[0]?.matched);
  availability.stockCountAccuracy = { counted, matched, accuracyPct: sharePct(matched, counted) };

  const lowestStock = take(
    [...visible].sort((a, b) => a.available_stock - b.available_stock
      || String(a.product_name).localeCompare(String(b.product_name))),
  );
  const highestSelling = take(
    [...visible]
      .filter((row) => row.unitsSold > 0)
      .sort((a, b) => b.unitsSold - a.unitsSold || b.revenue - a.revenue),
  );
  const nonMoving = take(
    visible
      .filter((row) => row.pace === 'non_moving')
      .sort((a, b) => b.available_stock - a.available_stock),
  );
  const slowMoving = take(
    visible
      .filter((row) => row.pace === 'slow_moving')
      .sort((a, b) => (b.daysOfCover || 0) - (a.daysOfCover || 0)),
  );
  const demandGaps = take(
    visible
      .filter((row) => row.unitsSold > row.available_stock)
      .sort((a, b) => (b.unitsSold - b.available_stock) - (a.unitsSold - a.available_stock)),
  );

  const buyers = buyerResult.rows.map((row) => ({
    customerId: String(row.customer_id),
    customerName: row.customer_name,
    branchId: row.branch_id == null ? null : String(row.branch_id),
    branchName: row.branch_name || 'Unassigned',
    unitsBought: int(row.units_bought),
    revenue: money(row.revenue),
    invoices: int(row.invoices),
  }));

  const highestBuyers = take([...buyers].sort((a, b) => b.unitsBought - a.unitsBought || b.revenue - a.revenue));
  const lowestBuyers = take([...buyers].sort((a, b) => a.unitsBought - b.unitsBought || a.revenue - b.revenue));

  const branchMap = new Map();
  for (const row of visible) {
    const key = row.branchId || 'none';
    if (!branchMap.has(key)) {
      branchMap.set(key, {
        branchId: row.branchId,
        branchName: row.branchName,
        unitsOnHand: 0,
        unitsSold: 0,
        skuCount: 0,
        outOfStock: 0,
        critical: 0,
        low: 0,
        nonMoving: 0,
      });
    }
    const branch = branchMap.get(key);
    branch.unitsOnHand += row.available_stock;
    branch.unitsSold += row.unitsSold;
    branch.skuCount += 1;
    if (row.status === 'Out of Stock') branch.outOfStock += 1;
    if (row.status === 'Critical Stock') branch.critical += 1;
    if (row.status === 'Low Stock') branch.low += 1;
    if (row.pace === 'non_moving') branch.nonMoving += 1;
  }

  const orgWide = !(branchScoped && bid != null);
  const unfiltered = !searchText && (!categoryName || categoryName === 'All');
  if (orgWide && unfiltered) {
    const activeBranches = await pool.query(
      `SELECT id, name FROM branches WHERE COALESCE(status, 'Active') = 'Active' ORDER BY name`,
    );
    for (const row of activeBranches.rows) {
      const key = String(row.id);
      if (!branchMap.has(key)) {
        branchMap.set(key, {
          branchId: key,
          branchName: row.name,
          unitsOnHand: 0,
          unitsSold: 0,
          skuCount: 0,
          outOfStock: 0,
          critical: 0,
          low: 0,
          nonMoving: 0,
        });
      }
    }
  }
  const byBranch = [...branchMap.values()].sort((a, b) => String(a.branchName).localeCompare(String(b.branchName)));
  const frequentProducts = take(
    [...visible]
      .filter((row) => row.unitsSold > 0)
      .sort((a, b) => b.unitsSold - a.unitsSold),
  );

  const payload = {
    dateFrom: resolved.start,
    dateTo: resolved.end,
    dayCount,
    periodLabel: resolved.rangeLabel,
    orgWide,
    notes: ANALYSIS_NOTES,
    categories: categoryResult.rows.map((row) => row.category_name),
    availability,
    lowestStock,
    highestSelling,
    frequentProducts,
    slowMoving,
    nonMoving,
    demandGaps,
    abc: take(assignAbcClasses(visible), 12),
    movement: {
      byType: moveResult.rows.map((row) => ({
        type: row.type,
        rows: int(row.rows),
        quantity: int(row.quantity),
      })),
      weeklySales: weekResult.rows.map((row) => ({
        weekStart: String(row.week_start || '').slice(0, 10),
        unitsSold: int(row.units_sold),
      })),
    },
    buyers: includeBuyers ? {
      highest: highestBuyers,
      lowest: lowestBuyers,
      buyerCount: buyers.length,
    } : null,
    byBranch: orgWide ? byBranch : [],
    recommendations: [],
    questions: [],
  };
  payload.recommendations = buildRecommendations({
    availability,
    lowestStock,
    nonMoving,
    demandGaps,
    byBranch,
    orgWide,
  });
  payload.questions = answerQuestions(payload);
  return payload;
}
