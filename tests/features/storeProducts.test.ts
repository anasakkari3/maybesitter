/**
 * The store products (payments lane, 2026-12-09): one per grant, the same ids
 * in the server's table, the app's table and the local StoreKit configuration
 * the simulator buys from, and no price below what its grant may spend.
 *
 * The app's table is read as text, never imported: the Backend CI job has no
 * mobile dependencies (memory: root tests cannot import mobile deps).
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { FEATURE_CATALOG, GRANT_IDS } from '../../lib/features/catalog.ts';
import { STORE_PRODUCTS, grantForProduct, productsCoverGrants } from '../../lib/features/storeProducts.ts';

const MOBILE = join(process.cwd(), 'mobile');

interface StoreKitSubscription { productID: string; displayPrice: string; groupNumber: number; subscriptionGroupID: string; recurringSubscriptionPeriod: string; type: string }
const storekit = JSON.parse(readFileSync(join(MOBILE, 'storekit', 'MaybeSitter.storekit'), 'utf8')) as {
  subscriptionGroups: { id: string; name: string; subscriptions: StoreKitSubscription[] }[];
  products: unknown[];
  version: { major: number };
};
const subscriptions = storekit.subscriptionGroups.flatMap(group => group.subscriptions);

test('every grant is sold by exactly one product, and every id maps back', () => {
  assert.equal(productsCoverGrants(), true);
  for (const product of STORE_PRODUCTS) assert.equal(grantForProduct(product.productId), product.grantId);
  assert.equal(grantForProduct('com.example.other'), null);
  assert.equal(grantForProduct(undefined), null);
  assert.equal(new Set(STORE_PRODUCTS.map(product => product.productId)).size, GRANT_IDS.length);
});

test('the local StoreKit configuration sells exactly the server’s products, monthly, at its prices', () => {
  assert.equal(storekit.version.major, 4);
  assert.deepEqual(storekit.products, [], 'add-ons are subscriptions, not one-time products');
  assert.deepEqual(subscriptions.map(sub => sub.productID).sort(), STORE_PRODUCTS.map(product => product.productId).sort());
  for (const sub of subscriptions) {
    const product = STORE_PRODUCTS.find(entry => entry.productId === sub.productID)!;
    assert.equal(sub.type, 'RecurringSubscription');
    assert.equal(sub.recurringSubscriptionPeriod, 'P1M');
    assert.equal(Math.round(Number(sub.displayPrice) * 100), product.listPriceUsdCents, sub.productID);
  }
});

test('each add-on is its own subscription group, except Gmail light and full, which share one', () => {
  const groupOf = new Map(subscriptions.map(sub => [sub.productID, sub.subscriptionGroupID]));
  const byServerGroup = new Map<string, Set<string>>();
  for (const product of STORE_PRODUCTS) {
    const ids = byServerGroup.get(product.group) ?? new Set<string>();
    ids.add(groupOf.get(product.productId)!);
    byServerGroup.set(product.group, ids);
  }
  for (const [group, ids] of Array.from(byServerGroup)) assert.equal(ids.size, 1, `${group} spans StoreKit groups`);
  assert.equal(storekit.subscriptionGroups.length, new Set(STORE_PRODUCTS.map(product => product.group)).size);
  const gmail = storekit.subscriptionGroups.find(group => group.subscriptions.some(sub => sub.productID.includes('gmail_full')))!;
  // Full ranks above light: moving from light to full is an upgrade.
  const level = (grant: string) => gmail.subscriptions.find(sub => sub.productID.includes(grant))!.groupNumber;
  assert.ok(level('gmail_full') < level('gmail_light'));
});

test('the app sells the same ids, each tied to the features its grant raises', () => {
  const source = readFileSync(join(MOBILE, 'src', 'purchases', 'products.ts'), 'utf8');
  const prefix = /const PREFIX = '([^']+)'/.exec(source)?.[1];
  assert.ok(prefix);
  const rows = Array.from(source.matchAll(/\{ productId: `\$\{PREFIX\}\.([a-z_]+)\.monthly`, grantId: '([a-z_]+)', features: \[([^\]]*)\] \}/g))
    .map(([, slug, grant, features]) => ({ productId: `${prefix}.${slug}.monthly`, grant, features: features!.match(/'([a-z_]+)'/g)!.map((f: string) => f.slice(1, -1)).sort() }));
  assert.equal(rows.length, STORE_PRODUCTS.length);
  for (const row of rows) {
    assert.equal(grantForProduct(row.productId), row.grant, row.productId);
    const raised = FEATURE_CATALOG.filter(manifest => manifest.grants[row.grant as never] !== undefined).map(manifest => manifest.id).sort();
    assert.deepEqual(row.features, raised, row.productId);
  }
});

test('no price adds more spend than it nets after 18% VAT and a 30% store fee', () => {
  for (const product of STORE_PRODUCTS) {
    const net = (product.listPriceUsdCents / 1.18) * 0.7;
    const added = FEATURE_CATALOG.reduce((sum, manifest) => {
      const cents = manifest.grants[product.grantId];
      return cents === undefined ? sum : sum + cents - (manifest.freeMonthlyCents ?? 0);
    }, 0);
    assert.ok(added <= net, `${product.grantId}: adds ${added}¢ vs ${net.toFixed(0)}¢ net`);
  }
  // Owner direction: Gmail is $4–5, never $2.
  for (const grant of ['gmail_light', 'gmail_full']) {
    assert.ok(STORE_PRODUCTS.find(product => product.grantId === grant)!.listPriceUsdCents >= 399);
  }
});
