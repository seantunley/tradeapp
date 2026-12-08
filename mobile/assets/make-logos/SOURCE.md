# Make logos for reports

Full-colour car-make logos the reports draw on a white block (`backend/core/pdf_support._resolve_make_logo_path`, #685).

- **Source:** [car-logos-dataset](https://github.com/filippofilip95/car-logos-dataset), tag `v2.8.0`, `logos/optimized/`, MIT licence (Copyright (c) Filip Varga). Downloaded once on 9 Dec 2026.
- **Held locally and in R2:** these files ship with the server image, and a copy is kept in R2 as the master. Nothing is ever fetched from GitHub or a CDN at run time.
- **Prepared:** trimmed to the logo, fitted in a 256×256 transparent square with a 6% margin.
- **Names:** our make slugs, the same as `mobile/assets/make-icons`. Five come from differently named dataset entries:

  | Our file | Dataset entry |
  |---|---|
  | `baic` | `baic-motor` |
  | `kinglong` | `king-long` |
  | `saic` | `saic-motor` |
  | `gwm` | `great-wall` |
  | `gac-motor` | `gac-group` |

- **Not covered:** 28 of our 105 makes have no logo in the dataset, so their report keeps the white icon on charcoal.
- **Trademarks:** the logos are their owners' trademarks, shown only to identify a car's make.
