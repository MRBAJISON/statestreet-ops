import { sql } from 'drizzle-orm';
import type { CollectionLine, DailyCustomerCollections } from '../collections';
import { db } from '../db';

// Use the payment's business date even when the original sale is older, settled,
// or has no daily report. Finance cash entries mirror the same credit receipts.
export function customerReceipts(from: string, to: string, storeId?: number) {
  return sql`
    select receipt.* from (
      select store_id, business_date, payment_method_id, amount, 'credit' as source
      from customer_credit_sale_payments
      union all
      select store_id, business_date, payment_method_id, amount, 'deposit'
      from customer_deposit_payments where payment_type in ('deposit', 'balance')
      union all
      select store_id, business_date, payment_method_id, additional_payment, 'exchange'
      from customer_credit_note_redemptions where additional_payment > 0
    ) receipt
    where receipt.business_date between ${from}::date and ${to}::date
      ${storeId ? sql`and receipt.store_id = ${storeId}` : sql``}
  `;
}

export async function getDailyCustomerCollections(storeId: number, date: string): Promise<DailyCustomerCollections> {
  const result = await db.execute(sql`
    with by_method as (
      select receipt.source, receipt.payment_method_id, coalesce(method.name, 'Unspecified') as name,
        (sum(receipt.amount) * 100)::bigint as cents
      from (${customerReceipts(date, date, storeId)}) receipt
      left join payment_methods method on method.id = receipt.payment_method_id
      group by receipt.source, receipt.payment_method_id, method.name
    )
    select coalesce((select sum(total_value) * 100 from customer_credit_sales
      where store_id = ${storeId} and business_date = ${date}::date), 0) as credit_sales_cents,
      coalesce(jsonb_agg(jsonb_build_object('source', source, 'paymentMethodId', payment_method_id,
        'name', name, 'cents', cents)), '[]'::jsonb) as lines
    from by_method
  `);
  const row = result.rows[0] as { credit_sales_cents: string; lines: CollectionLine[] };
  return { creditSalesCents: Number(row.credit_sales_cents), lines: row.lines };
}
