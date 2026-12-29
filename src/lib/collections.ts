import { draftMoneyToCents } from './daily-report-form';

export const collectionSources = [
  { key: 'regular', name: 'Sales payments' },
  { key: 'credit', name: 'Credit payments' },
  { key: 'deposit', name: 'Deposits and balances' },
  { key: 'exchange', name: 'Exchange top-ups' },
] as const;

export type CollectionLine = {
  source: 'credit' | 'deposit' | 'exchange';
  paymentMethodId: number | null;
  name: string;
  cents: number;
};

export interface DailyCustomerCollections {
  creditSalesCents: number;
  lines: CollectionLine[];
}

type Payment = { paymentMethodId: number; amount: string | number };

// Keep the editable sales payments separate for reconciliation. Customer receipts
// are already posted and must never be sent back as daily payment lines.
export function combineCollections(
  payments: Payment[],
  lines: CollectionLine[],
  methodNames: Map<number, string>
) {
  const methods = new Map<number | null, { name: string; cents: number }>();
  const sources = { regular: 0, credit: 0, deposit: 0, exchange: 0 };
  function add(id: number | null, name: string, cents: number, source: keyof typeof sources) {
    if (!cents) return;
    sources[source] += cents;
    methods.set(id, { name, cents: (methods.get(id)?.cents ?? 0) + cents });
  }
  for (const { paymentMethodId: id, amount } of payments) {
    const cents = typeof amount === 'string' ? draftMoneyToCents(amount) : Math.round(amount * 100);
    add(id, methodNames.get(id) ?? `Method ${id}`, cents, 'regular');
  }
  for (const line of lines) add(line.paymentMethodId, line.name, line.cents, line.source);
  return {
    sources,
    methods: [...methods].map(([id, method]) => ({ id, ...method })).sort((a, b) => b.cents - a.cents),
    totalCents: sources.regular + sources.credit + sources.deposit + sources.exchange,
  };
}
