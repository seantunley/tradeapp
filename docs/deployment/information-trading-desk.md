# Trading desk pilot

Trading desk is a dealer worklist at `/trading-desk`. Receiving links to the submitted vehicle’s detail page and Giving links to Give cover details. Those destinations handle cover and outcome changes.

## Release sequence

1. After review, follow the existing development promotion process in [TradeApp development foundation](development-foundation.md). Deploy the backward-compatible Railway API with the desk disabled. Check `/api/operations/live` and `/api/operations/ready`, then check the existing submissions and cover reads with a synthetic dealer account.
2. Build the Vercel frontend from `mobile` with `yarn build:web`. Through the configured Cloudflare app entry point, verify that the menu entry stays hidden and the direct route shows the unavailable state while the flag is off.
3. Set `TRADING_DESK_DEALERSHIPS` to the comma-separated IDs of the synthetic pilot dealerships, then set `TRADING_DESK_ENABLED=1` on Railway development. An empty allowlist enables every dealership when the feature is on. A group’s All dealerships view requires every dealership in that group to be included in the pilot. Giving requires cover-agent permission.
4. With synthetic dealers at two dealerships, submit a car, place and revise a cover, and confirm that the owner gets one row with the correct latest change. Renew at the same price and confirm the price-change time stays put. Try opening both panes’ vehicle links, browser Back, and backing out of the phone detail. Check a fresh browser and an already installed PWA after it updates. Confirm that the other covering dealer’s amount stays private and that merely observing the desk triggers no vendor calls.
5. Exercise a failed feed request, reconnect, economy mode, dealership switching during a read, and both known and unavailable deadlines. Record the actual frontend and backend revisions, errors, and latency before widening the pilot.

## Local read baseline

The synthetic dataset contains 10 vehicles per dealership in the normal case and 1,005 per dealership in the capped case. Measurements use the in-process HTTP app and local PostgreSQL with warm connections. Time is the median of three measurements. Bytes cover uncompressed JSON without vehicle thumbnails. SQL statement counts include database connection housekeeping. Existing reads comprise `/api/submissions/my`, `/api/cover/submissions`, and `/api/cover/mine`. Desk reads are the first 40 rows of each feed, after access has been established.

| Dataset and reads | Requests | Time (ms) | Bytes | SQL statements |
| --- | ---: | ---: | ---: | ---: |
| Normal, existing lists | 3 | 48.6 | 12,302 | 46 |
| Normal, desk feeds | 2 | 37.7 | 8,905 | 44 |
| Capped, existing lists | 3 | 2,928.4 | 1,004,156 | 46 |
| Capped, desk feeds | 2 | 1,192.3 | 43,290 | 44 |

Receiving ranks the latest 1,000 eligible submissions in the current scope and reports when that window is capped. The desk reads all covers associated with each vehicle in that window, including covers beyond the cover comparison display limit. Older records with missing or capped price history can have incomplete activity. The API reports this without inferring a price change from a renewal.

## Rollback

Disable `TRADING_DESK_ENABLED` to stop both the menu entry and the desk feeds. Keep the additive cover activity fields in place if the frontend rolls back. If needed, restore the prior reviewed web or API deployment and check Get cover, Give cover, Covers received, and Feed deadlines. No cover data migration is needed.
