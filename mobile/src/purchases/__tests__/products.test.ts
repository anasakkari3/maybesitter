import { describe, expect, it } from '@jest/globals';
import { readFileSync } from 'fs';
import { join } from 'path';
import { PRODUCTS, PRODUCT_IDS, isKnownProduct, productsForFeature } from '../products';

/**
 * The app's product table against the local StoreKit configuration the
 * simulator sells from. The server's side of the same check is
 * `tests/features/storeProducts.test.ts` at the repository root.
 */
const storekit = JSON.parse(readFileSync(join(__dirname, '..', '..', '..', 'storekit', 'MaybeSitter.storekit'), 'utf8')) as {
  subscriptionGroups: { subscriptions: { productID: string }[] }[];
};

describe('the products', () => {
  it('are exactly the subscriptions the local StoreKit configuration sells', () => {
    const sold = storekit.subscriptionGroups.flatMap(group => group.subscriptions.map(sub => sub.productID)).sort();
    expect([...PRODUCT_IDS].sort()).toEqual(sold);
  });

  it('name the features each one raises, so a row knows its offers', () => {
    expect(productsForFeature('gmail_reading').map(product => product.grantId)).toEqual(['gmail_light', 'gmail_full']);
    expect(productsForFeature('memory_translation').map(product => product.grantId)).toEqual(['memory_plus']);
    expect(productsForFeature('football')).toEqual([]);
    expect(new Set(PRODUCTS.map(product => product.grantId)).size).toBe(PRODUCTS.length);
    expect(isKnownProduct(PRODUCT_IDS[0]!)).toBe(true);
    expect(isKnownProduct('com.example.other')).toBe(false);
  });
});
