import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Client } from 'pg';
import { testDatabaseUrl } from './test-database';

const databaseUrl = testDatabaseUrl(process.env.TEST_DATABASE_URL);
const describeWithDatabase = databaseUrl ? describe : describe.skip;

describeWithDatabase('customer credit-sale ledger', () => {
  const client = new Client({ connectionString: databaseUrl });
  let userId: number;
  let storeId: number;
  let categoryOneId: number;
  let categoryTwoId: number;
  let productId: number;
  let paymentMethodId: number;

  beforeAll(async () => {
    process.env.DATABASE_URL = databaseUrl;
    process.env.DATABASE_DRIVER = 'node-postgres';
    await client.connect();
    await client.query(`
      truncate table
        audit_events, cash_transactions, customer_credit_sale_payments,
        customer_credit_sale_items, customer_credit_sales, payment_methods,
        products, brands, categories, stores, users
      restart identity cascade
    `);
    userId = Number((await client.query(`
      insert into users (name, email, password_hash, role, department, store)
      values ('Credit Test Manager', 'credit-test@example.com', 'not-used', 'store-manager', 'commercial', 'credit-store')
      returning id
    `)).rows[0].id);
    storeId = Number((await client.query(`insert into stores (code, name) values ('credit-store', 'Credit Store') returning id`)).rows[0].id);
    const categories = await client.query(`
      insert into categories (code, name, sort_order)
      values ('credit-shirts', 'Credit Shirts', 1), ('credit-shoes', 'Credit Shoes', 2)
      returning id, code
    `);
    categoryOneId = Number(categories.rows.find((row) => row.code === 'credit-shirts').id);
    categoryTwoId = Number(categories.rows.find((row) => row.code === 'credit-shoes').id);
    const brandId = Number((await client.query(`insert into brands (code, name) values ('credit-brand', 'Credit Brand') returning id`)).rows[0].id);
    productId = Number((await client.query(`
      insert into products (sku, name, brand_id, category_id, selling_price)
      values ('CREDIT-TEE', 'Credit Tee', $1, $2, '125.00') returning id
    `, [brandId, categoryOneId])).rows[0].id);
    paymentMethodId = Number((await client.query(`insert into payment_methods (code, name, sort_order) values ('credit-cash', 'Cash', 1) returning id`)).rows[0].id);
  });

  afterAll(async () => { await client.end(); });

  it('records category-linked items, settles payments, and returns a receipt view', async () => {
    const { addCreditSalePayment, createCreditSale, getCreditSalePaymentReceipt, listCustomerTransactions } = await import('./customer-transactions');
    const user = {
      id: String(userId), name: 'Credit Test Manager', email: 'credit-test@example.com',
      role: 'store-manager' as const, department: 'commercial' as const, store: 'credit-store',
    };
    const { id: saleId } = await createCreditSale(user, {
      type: 'credit-sale', businessDate: '2026-09-11', storeId,
      customerName: 'Credit Customer', customerPhone: '0240000000',
      items: [
        { categoryId: categoryOneId, productId, productName: 'Credit Tee', quantity: 2 },
        { categoryId: categoryTwoId, productName: 'Uncatalogued shoe', quantity: 1, unitPrice: '150' },
      ],
    });
    let listed = await listCustomerTransactions(user, storeId, '2026-09-11', false, true);
    expect(listed.creditSales[0]).toMatchObject({ id: saleId, totalValue: 400, balanceValue: 400, status: 'open' });
    expect(listed.creditSales[0].items.map((item) => item.categoryId)).toEqual([categoryOneId, categoryTwoId]);

    const firstPayment = await addCreditSalePayment(user, saleId, {
      type: 'credit-sale', action: 'payment', businessDate: '2026-09-12', amount: '100', paymentMethodId,
    });
    expect(firstPayment).toMatchObject({ status: 'partial', openValue: 300 });
    const secondPayment = await addCreditSalePayment(user, saleId, {
      type: 'credit-sale', action: 'payment', businessDate: '2026-09-12', amount: '300', paymentMethodId,
    });
    expect(secondPayment).toMatchObject({ status: 'settled', openValue: 0 });

    listed = await listCustomerTransactions(user, storeId, '2026-09-11', false, true);
    expect(listed.creditSales[0]).toMatchObject({ status: 'settled', balanceValue: 0, paidValue: 400 });
    const receipt = await getCreditSalePaymentReceipt(user, saleId, secondPayment.paymentId);
    expect(receipt).toMatchObject({
      creditNumber: 'CR-credit-store-1', receiptNumber: 'RCP-credit-store-2',
      amount: 300, previousBalance: 300, remainingBalance: 0, paymentMethodName: 'Cash',
    });
  });

  function manager() {
    return {
      id: String(userId), name: 'Credit Test Manager', email: 'credit-test@example.com',
      role: 'store-manager' as const, department: 'commercial' as const, store: 'credit-store',
    };
  }

  it('records upfront payment once, then adds 5,000 recovered to 10,000 received without raising revenue', async () => {
    const { createCreditSale, addCreditSalePayment, getCreditSalePaymentReceipt, dailyCollectionsForUser } = await import('./customer-transactions');
    const { getDailyStoreReportSupplement } = await import('./reporting/daily-store-report');
    const { getStoreGroupDailyReport } = await import('./reporting/store-group-daily-report');
    const { combineCollections } = await import('./collections');
    const user = manager();
    const firstDay = '2026-09-14';
    const nextDay = '2026-09-15';
    const { id, paymentId } = await createCreditSale(user, {
      type: 'credit-sale', businessDate: firstDay, storeId, customerName: 'Sample buyer',
      items: [{ categoryId: categoryOneId, productName: 'Test item', unitPrice: '7000.00', quantity: 1 }],
      initialPayment: { amount: '2000.00', paymentMethodId, reference: 'UPFRONT' },
    });
    expect(paymentId).toBeTruthy();
    expect((await client.query('select status, open_value from customer_credit_sales where id=$1', [id])).rows[0])
      .toMatchObject({ status: 'partial', open_value: '5000.00' });
    const cash = await client.query(`select amount from cash_transactions where source_type='customer-credit-sale-payment' and source_id=$1`, [paymentId]);
    expect(cash.rows).toEqual([{ amount: '2000.00' }]);
    const before = await dailyCollectionsForUser(user, storeId, firstDay);
    expect(before.creditSalesCents).toBe(700000);
    expect(combineCollections([], before.lines, new Map()).totalCents).toBe(200000);
    await addCreditSalePayment(user, id, {
      type: 'credit-sale', action: 'payment', businessDate: nextDay, amount: '5000', paymentMethodId,
    });
    const receipt = await getCreditSalePaymentReceipt(user, id, paymentId!);
    expect(receipt).toMatchObject({ previousBalance: 7000, remainingBalance: 5000, amount: 2000, reference: 'UPFRONT' });
    const later = await dailyCollectionsForUser(user, storeId, nextDay);
    expect(later.creditSalesCents).toBe(0);
    expect(combineCollections([], later.lines, new Map()).totalCents).toBe(500000);
    const reportId = (await client.query(`insert into daily_reports (store_id, business_date, status, created_by_user_id, updated_by_user_id)
      values ($1, $2, 'draft', $3, $3) returning id`, [storeId, nextDay, userId])).rows[0].id;
    await client.query(`insert into daily_sales_lines (daily_report_id, category_id, gross_revenue, cogs)
      values ($1, $2, 10000, 0)`, [reportId, categoryOneId]);
    await client.query('insert into daily_payment_lines (daily_report_id, payment_method_id, amount) values ($1, $2, 10000)', [reportId, paymentMethodId]);
    expect(combineCollections([{ paymentMethodId, amount: '10000' }], later.lines, new Map()).totalCents).toBe(1500000);
    await client.query("update daily_reports set status='approved' where id=$1", [reportId]);

    const daily = await dailyCollectionsForUser(user, storeId, nextDay);
    expect(daily.creditSalesCents).toBe(0);
    const pdf = await getDailyStoreReportSupplement(storeId, nextDay, 10000, 1);
    expect(pdf.collectionLines).toEqual(daily.lines);
    const group = await getStoreGroupDailyReport({ id: 1, code: 'sample', name: 'Sample' }, nextDay, [storeId]);
    expect(combineCollections(group!.payments, group!.collectionLines, new Map()).totalCents).toBe(1500000);
    expect(group?.totals.netRevenue).toBe(10000);
    expect(combineCollections([], (await dailyCollectionsForUser(user, storeId, firstDay)).lines, new Map()).totalCents).toBe(200000);
    const other = Number((await client.query("insert into stores (code, name) values ('other', 'Other') returning id")).rows[0].id);
    await expect(dailyCollectionsForUser(user, other, nextDay)).rejects.toMatchObject({ status: 403 });

  });

  it('rejects invalid payments without saving a sale and allows initial settlement in full', async () => {
    const { createCreditSale, addCreditSalePayment } = await import('./customer-transactions');
    const input = {
      type: 'credit-sale' as const, businessDate: '2026-09-16', storeId, customerName: 'Test buyer',
      items: [{ categoryId: categoryOneId, productId, productName: 'Credit Tee', quantity: 1, unitPrice: '1000' }],
    };
    for (const initialPayment of [{ amount: '125.01', paymentMethodId }, { amount: '20', paymentMethodId: 999999 }]) {
      await expect(createCreditSale(manager(), { ...input, initialPayment })).rejects.toMatchObject({ status: 400 });
    }
    const { id } = await createCreditSale(manager(), { ...input, initialPayment: { amount: '125', paymentMethodId } });
    expect((await client.query('select status, open_value from customer_credit_sales where business_date=$1', [input.businessDate])).rows)
      .toEqual([{ status: 'settled', open_value: '0.00' }]);
    await expect(addCreditSalePayment(manager(), id, {
      type: 'credit-sale', action: 'payment', businessDate: input.businessDate, amount: '1', paymentMethodId,
    })).rejects.toMatchObject({ status: 409 });
  });

  it('counts deposits, later balances and exchange top-ups by date, excluding refunds and redeemed credit', async () => {
    const { getDailyCustomerCollections } = await import('./reporting/collections');
    const depositId = (await client.query(`insert into customer_deposits
      (store_id, business_date, customer_name, product_id, product_name, quantity, total_value, created_by_user_id)
      values ($1, '2026-09-17', 'Sample', $2, 'Test item', 1, 100, $3) returning id`, [storeId, productId, userId])).rows[0].id;
    await client.query(`insert into customer_deposit_payments
      (deposit_id, store_id, business_date, payment_type, amount, payment_method_id, created_by_user_id)
      values ($1, $2, '2026-09-17', 'deposit', 25, $3, $4), ($1, $2, '2026-09-18', 'balance', 75, $3, $4),
             ($1, $2, '2026-09-18', 'refund', 10, null, $4)`, [depositId, storeId, paymentMethodId, userId]);
    const noteId = (await client.query(`insert into customer_credit_notes
      (store_id, business_date, customer_name, reason, requested_value, approved_value, status, submitted_by_user_id)
      values ($1, '2026-09-17', 'Sample', 'Test', 50, 50, 'redeemed', $2) returning id`, [storeId, userId])).rows[0].id;
    await client.query(`insert into customer_credit_note_redemptions
      (credit_note_id, store_id, business_date, replacement_description, replacement_value, credit_applied, additional_payment, created_by_user_id)
      values ($1, $2, '2026-09-18', 'Test', 65, 50, 15, $3)`, [noteId, storeId, userId]);
    expect((await getDailyCustomerCollections(storeId, '2026-09-17')).lines.map((line) => line.cents)).toEqual([2500]);
    const daily = await getDailyCustomerCollections(storeId, '2026-09-18');
    expect(daily.lines.map((line) => line.cents).sort()).toEqual([1500, 7500]);
  });
});
