# ContractKeeper benchmark

Baseline commit: `520f98fabd4e2212337efa0a9b858e7cdbe4574a`

| measure | value |
| --- | --- |
| scenarios in corpus | 16 |
| valid (mutation applied) | 16 |
| invalid (excluded) | 0 |
| labelled breaking | 8 |
| labelled compatible | 8 |
| true positives | 8 |
| false positives | 0 |
| true negatives | 8 |
| false negatives | 0 |
| precision | 100.0% |
| recall | 100.0% |
| specificity | 100.0% |
| contracts frozen before the run | yes |
| repair stage | not run: the repair stage needs a model key (CK_MODEL). Detection below is the deterministic half. |

## Every scenario, including the misses

| scenario | label | outcome | failing consumer scenarios |
| --- | --- | --- | --- |
| B01-rename-priceCents | breaking | true-positive | consumer.products.price, consumer.product.detail |
| B02-price-as-string | breaking | true-positive | consumer.products.price, consumer.product.detail |
| B03-drop-currency | breaking | true-positive | consumer.products.price |
| B04-inventory-quantity-rename | breaking | true-positive | consumer.inventory.count |
| B05-order-total-rename | breaking | true-positive | consumer.order.total |
| B06-status-created | breaking | true-positive | consumer.products.price |
| B07-inventory-envelope-rename | breaking | true-positive | consumer.inventory.count |
| B08-single-product-rename | breaking | true-positive | consumer.product.detail |
| C01-add-description | compatible | true-negative | — |
| C02-extra-product | compatible | true-negative | — |
| C03-rename-product | compatible | true-negative | — |
| C04-health-alias | compatible | true-negative | — |
| C05-inventory-extra-field | compatible | true-negative | — |
| C06-cache-header | compatible | true-negative | — |
| C07-order-status-value | compatible | true-negative | — |
| C08-stock-number-change | compatible | true-negative | — |

A false negative is a breaking change this crew would have missed. A false positive is a compatible change it would have stopped for a human. Both are printed, not hidden.