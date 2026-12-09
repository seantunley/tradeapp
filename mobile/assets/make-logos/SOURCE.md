# Make logos for reports

Full-colour car-make logos the reports draw on a white block (`backend/core/pdf_support._resolve_make_logo_path`, #685).

- **Source:** [car-logos-dataset](https://github.com/filippofilip95/car-logos-dataset), tag `v2.8.0`, commit `e3abce1356030bda9f4a611f632d96127ae1a93a`, `logos/optimized/`. Downloaded once on 9 Dec 2026.
- **Licence:** MIT, Copyright (c) 2019-2026 filippofilip95 and contributors. The full upstream notice is in [`LICENSE`](LICENSE) beside the files and ships with them.
- **Trademarks:** the logos are their owners' trademarks (the MIT licence covers the dataset's own work, not the marks), shown only to identify a car's make.
- **Held locally and in R2:** these files ship with the server image, and a copy is kept in R2 as the master, under the private versioned prefix `brand-assets/make-logos/v2.8.0/`, outside the media and PDF clean-ups. Nothing is ever fetched from GitHub, a CDN or R2 at run time.
- **Checksums:** [`MANIFEST.sha256`](MANIFEST.sha256) lists the SHA-256 of every file. `tests_docstore/test_make_logos.py` checks the files against it and that every PNG decodes.
- **R2 copy and restore:** `backend/scripts/r2_publish_make_logos.py` uploads, then reads every object back and compares it with the manifest (`--verify` only checks; `--restore DIR` writes the R2 copies into an empty folder, verified). Run it with the service's settings, e.g. `railway run`.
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
