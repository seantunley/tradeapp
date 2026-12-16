# Operations desktop comparisons · #1180

Each pair shows the original HTML prototype on the left and the React Native Web implementation on the right. Both use the same viewport. Click an image for full size.

The local browser harness used synthetic Operations responses, the app theme and fonts, and an icon adapter for Expo. No live server data or provider calls were used. The prototype has its own demo controls and sample readings. The implementation uses the actual session controls, server windows, permission checks and diagnostic actions. Figures, chart shapes and available records therefore vary. The scan API supplies its median across reads, so the table shows the method and retains the aggregate median below.

## Desktop at 1440 × 900

### Overview

![Overview comparison](overview-1440.webp)

### Dealer workflows

![Dealer workflows comparison](workflows-1440.webp)

### Workflow inspector

![Workflow inspector comparison](inspect-1440.webp)

### Incidents

![Incidents comparison](incidents-1440.webp)

### Endpoints

![Endpoints comparison](endpoints-1440.webp)

### Topology & flows

![Topology & flows comparison](topology-1440.webp)

### Database

![Database comparison](database-1440.webp)

### Performance

![Performance comparison](performance-1440.webp)

### Trends

![Trends comparison](trends-1440.webp)

### Infrastructure

![Infrastructure comparison](infrastructure-1440.webp)

### Disc scans

![Disc scans comparison](scans-1440.webp)

### Security

![Security comparison](security-1440.webp)

### Encryption & backups

![Encryption & backups comparison](protection-1440.webp)

### Runbooks

![Runbooks comparison](runbooks-1440.webp)

### Thresholds

![Thresholds comparison](thresholds-1440.webp)

## Additional workflow checks

[Overview at 1280 × 720](overview-1280.webp) · [Inspector at 1280 × 720](inspect-1280.webp) · [Workflows at 1920 × 1080](workflows-1920.webp)

![Implemented desktop with one sign-in](one-sample-1440.webp)

The table and investigation panel were checked with a 642 ms reading against a 500 ms warning level, one sign-in and no samples. The last two scenarios keep unavailable readings blank and show sampling progress. The app retains the extra details needed to diagnose failures and adjust thresholds. Native screens and the full-screen NOC walls are outside this comparison.

## Review checks

In Chromium, filtering out the selected submissions route closed its chart. Hovering the active endpoint and workflow preserved their tints. One failed sign-in among 654 samples with a healthy server verdict kept the failure count visible without an attention warning. A partial 15-minute window with 32 samples retained its measured 634 ms p95 and the partial label on both screens.

## Snapshot cost

The local benchmark used a fixed synthetic snapshot and the server's workflow counters with 28 requests per workflow per minute over 30 minutes. Times are medians of 150 runs, including workflow calculation when requested and compact JSON serialization. Gzip sizes are for comparison. The timings exclude compression, database access and network latency.

| Snapshot | JSON bytes | Gzip bytes | Median time |
| --- | ---: | ---: | ---: |
| Without workflows | 1,188 | 427 | 0.009 ms |
| Five server workflows | 6,239 | 835 | 0.366 ms |
| Five plus sampled Home | 7,122 | 859 | 0.464 ms |

Performance requests the extra data on a cache miss. Subsequent polls can reuse the window until the next minute on the same server with the same sampling access. The existing poll interval is unchanged.
