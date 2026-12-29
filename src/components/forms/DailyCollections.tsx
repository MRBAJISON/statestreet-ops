'use client';

import { useCallback, useEffect, useState } from 'react';
import { Button } from '@/components/ui/button';
import { collectionSources, combineCollections, type DailyCustomerCollections } from '@/lib/collections';

export function useDailyCollections(
  storeId: number | undefined,
  businessDate: string,
  payments: { paymentMethodId: number; amount: string }[],
  methodNames: Map<number, string>,
) {
  const [revision, setRevision] = useState(0);
  const refresh = useCallback(() => setRevision((value) => value + 1), []);
  const key = `${storeId}/${businessDate}/${revision}`;
  const [result, setResult] = useState<{ key: string; data?: DailyCustomerCollections }>();

  useEffect(() => {
    if (!storeId || !businessDate) return;
    const controller = new AbortController();
    const params = new URLSearchParams({ collections: 'true', storeId: String(storeId), businessDate });
    fetch(`/api/customer-transactions?${params}`, { signal: controller.signal, cache: 'no-store' })
      .then(async (response) => {
        if (!response.ok) throw new Error('Failed to load collections');
        const data: DailyCustomerCollections = await response.json();
        if (!controller.signal.aborted) setResult({ key, data });
      })
      .catch(() => { if (!controller.signal.aborted) setResult({ key }); });
    window.addEventListener('focus', refresh);
    return () => {
      controller.abort();
      window.removeEventListener('focus', refresh);
    };
  }, [businessDate, key, refresh, storeId]);

  const data = result?.key === key ? result.data : undefined;
  return {
    refresh,
    error: result?.key === key && !data,
    creditSalesCents: data?.creditSalesCents ?? 0,
    totals: data ? combineCollections(payments, data.lines, methodNames) : null,
  };
}

export function DailyCollections({ collections, currency }: {
  collections: ReturnType<typeof useDailyCollections>;
  currency: string;
}) {
  const { totals, error, refresh } = collections;
  if (error) return (
    <div role="alert" className="flex items-center gap-2 text-sm">
      Collections unavailable. <Button type="button" variant="outline" size="sm" onClick={refresh}>Try again</Button>
    </div>
  );
  if (!totals) return <p role="status" className="text-sm text-muted-foreground">Loading collections…</p>;
  const formatter = new Intl.NumberFormat('en-GH', { style: 'currency', currency });
  const sources = collectionSources.map(({ key, name }) => ({ name, cents: totals.sources[key] }));
  return (
    <section className="rounded-lg border bg-card text-sm">
      <div className="flex flex-wrap items-center justify-between gap-2 rounded-t-lg bg-primary/5 px-4 py-3">
        <h3 className="font-semibold">Total collected</h3>
        <span className="text-lg font-semibold tabular-nums text-primary">{formatter.format(totals.totalCents / 100)}</span>
      </div>
      <div className="grid gap-5 p-4 lg:grid-cols-2">
        {[{ title: 'By source', rows: sources }, { title: 'By payment method', rows: totals.methods }].map(({ title, rows }) => (
          <div key={title}>
            <h4 className="mb-2 font-medium">{title}</h4>
            <dl className="divide-y">
              {rows.map(({ name, cents }, index) => (
                <div key={index} className="flex flex-wrap justify-between gap-2 py-2">
                  <dt className="text-muted-foreground">{name}</dt>
                  <dd className="font-medium tabular-nums">{formatter.format(cents / 100)}</dd>
                </div>
              ))}
            </dl>
            {!rows.length && <p className="text-muted-foreground">No payments received.</p>}
          </div>
        ))}
      </div>
    </section>
  );
}
