import { describe, expect, it } from 'vitest';
import { combineCollections } from './collections';
import { createCreditSaleSchema } from './contracts/customer-transactions';

describe('customer collections', () => {
  const sale = {
    type: 'credit-sale', businessDate: '2026-09-09', customerName: 'Sample customer',
    items: [{ categoryId: 1, productName: 'Test item', quantity: 1, unitPrice: '5000' }],
  };
  it('supports no upfront payment and validates the amount and method together', () => {
    expect(createCreditSaleSchema.safeParse(sale).success).toBe(true);
    for (const initialPayment of [{ amount: '2000' }, { amount: '0', paymentMethodId: 1 },
      { amount: '-2', paymentMethodId: 1 }, { amount: '0.059', paymentMethodId: 1 }]) {
      expect(createCreditSaleSchema.safeParse({ ...sale, initialPayment }).success).toBe(false);
    }
    expect(createCreditSaleSchema.parse({ ...sale, initialPayment: { amount: '2000', paymentMethodId: 1 } })
      .initialPayment?.amount).toBe('2000.00');
  });

  it('adds receipts by source and method without changing ordinary payment input', () => {
    const payments = [{ paymentMethodId: 1, amount: '10000.05' }, { paymentMethodId: 2, amount: '' }];
    const totals = combineCollections(payments, [
      { source: 'credit', name: 'Cash', paymentMethodId: 1, cents: 499995 },
      { source: 'exchange', name: 'Cash', paymentMethodId: 1, cents: 115 },
      { source: 'deposit', name: 'MoMo', paymentMethodId: 2, cents: 505 },
    ], new Map([[1, 'Cash'], [2, 'MoMo']]));
    expect(totals.totalCents).toBe(1500620);
    expect(totals.methods.map((row) => row.cents)).toEqual([1500115, 505]);
    expect(payments[0].amount).toBe('10000.05');
    expect(combineCollections([], [], new Map()).totalCents).toBe(0);
  });

});
