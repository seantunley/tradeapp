# Additional make badges for Give cover

The [static mapping](../../src/redesign/give/pickLogos.ts) uses local files. The catalogue controls which makes appear. Each badge identifies a vehicle make and belongs to its respective owner. No artwork is retrieved from other sites at runtime.

The SEAT, LDV and Maybach PNGs are downscaled to a maximum edge of 256 pixels for the picker. The source artwork and its aspect ratio are preserved.

## Picker assets for #1262

The [offline builder](../../scripts/build-picker-art.cjs) reads the static mapping, the four stock photos and the header mark. With sharp 0.34.5 available to Node, run `node scripts/build-picker-art.cjs` from `mobile` after changing the badges. Commit the resulting `assets/picker` files together. The sheet uses the same light and dark backgrounds as the individual bubbles. The grid records the exact badge order. Store only confirmed artwork. The remaining names in the checked catalogue are AIM, Asia Wing, Brandt BRV, Dmc, Dtv, Haise, Hajadu and Nanfeng.

The grid expands to the smallest square that fits all badges. [The picker tests](../../__tests__/coverPicks.test.ts) verify SHA-256 fingerprints for the source artwork, mapping and background choices, and for the encoded sheet. Run the builder again after replacing an image even when its filename stays the same.

| Badge | Source artwork and identification |
| --- | --- |
| birkin.png | Upper wordmark from the [Birkin Direct USA header](https://birkindirect-usa.com/wp-content/uploads/2014/03/Best-BIRKIN-Logo.png) on the [distributor website](https://birkindirect-usa.com/), cropped above the distributor name. |
| cam.jpg | [CAM](https://mpdm.co.za/wp-content/uploads/2023/04/cam.jpg) for the [Inyathi, Rhino and Leo](https://mpdm.co.za/cam/) |
| cmc.jpg | [CMC](https://mpdm.co.za/wp-content/uploads/2023/04/cmc.jpg) for the [Amandla, Cyrus and Plutus](https://mpdm.co.za/cmc/) |
| everione.png | [EVerione artwork](https://static.wixstatic.com/media/59a660_13a5ea76f0694999a04d7a256237588b~mv2.png) from [EV1 Happy](https://www.everione.africa/ev1happy) |
| jiayuan.png | [Jiayuan header](http://www.jiayuan-ev.com/images/logo.png) from the [manufacturer](http://www.jiayuan-ev.com/) |
| polarsun.jpg | [Polarsun](https://mpdm.co.za/wp-content/uploads/2023/04/polarsun.jpg) from [MPDM](https://mpdm.co.za/polarsun/) |
| soyat.jpg | [Soyat](https://mpdm.co.za/wp-content/uploads/2023/04/soyat.jpg) from [MPDM](https://mpdm.co.za/soyat/) |
| srm.png | [SRM wordmark](https://static.wixstatic.com/media/3ec61a_876f73edfd1d4a7893e6166ddc1492a2~mv2.png) from [the South African T3 distributor](https://www.enviroauto.co.za/srm-t3-electric-bakkie) |
| us-truck.png | [US Trucks header](https://ustrucks.co.za/wp-content/themes/ustrucks/assets/images/logo-dark.png) from [US Trucks South Africa](https://ustrucks.co.za/) |

## Source records

The ten additional files from [car-logos-dataset v2.8.0](https://github.com/filippofilip95/car-logos-dataset/tree/e3abce1356030bda9f4a611f632d96127ae1a93a/logos/optimized) use the [same MIT notice as the report pack](../make-logos/LICENSE). The six numbered JPGs match the [Cars_Data brand table](https://github.com/utf6/Cars_Data/blob/6ef6168838cf0ec9ebfb9442b4203e7706edbad8/csv/1.csv) and include its [MIT notice](LICENSE). Other marks come from the linked manufacturer or local distributor. These datasets' licences do not transfer trademark rights.

| Local badge | Original |
| --- | --- |
| ashok-leyland.png | [www.ashokleyland.co.ke](https://www.ashokleyland.co.ke/__l5e/assets-v1/f735dd94-77ca-4965-a4ff-75e3a78301d3/ashok-leyland-logo.png) |
| backdraft.png | [backdraftracing.co.za](https://backdraftracing.co.za/wp-content/uploads/bdr-logo-white.png) |
| bajaj.png | [www.bajajauto.com](https://www.bajajauto.com/en-za/-/media/globalbajajauto/common-media/common-icons/newbajajlogo.png) |
| baw.jpg | [Cars_Data](https://raw.githubusercontent.com/utf6/Cars_Data/6ef6168838cf0ec9ebfb9442b4203e7706edbad8/Logo/154.JPG) |
| cadillac.png | [car-logos-dataset](https://raw.githubusercontent.com/filippofilip95/car-logos-dataset/e3abce1356030bda9f4a611f632d96127ae1a93a/logos/optimized/cadillac.png) |
| daihatsu.png | [car-logos-dataset](https://raw.githubusercontent.com/filippofilip95/car-logos-dataset/e3abce1356030bda9f4a611f632d96127ae1a93a/logos/optimized/daihatsu.png) |
| dfsk.jpg | [Cars_Data](https://raw.githubusercontent.com/utf6/Cars_Data/6ef6168838cf0ec9ebfb9442b4203e7706edbad8/Logo/142.JPG) |
| force.png | [car-logos-dataset](https://raw.githubusercontent.com/filippofilip95/car-logos-dataset/e3abce1356030bda9f4a611f632d96127ae1a93a/logos/optimized/force-motors.png) |
| fudi.jpg | [Cars_Data](https://raw.githubusercontent.com/utf6/Cars_Data/6ef6168838cf0ec9ebfb9442b4203e7706edbad8/Logo/141.JPG) |
| golden-journey.png | [www.goldenjourneysa.co.za](https://www.goldenjourneysa.co.za/images/logo.png) |
| gonow.png | [car-logos-dataset](https://raw.githubusercontent.com/filippofilip95/car-logos-dataset/e3abce1356030bda9f4a611f632d96127ae1a93a/logos/optimized/gonow.png) |
| hummer.png | [car-logos-dataset](https://raw.githubusercontent.com/filippofilip95/car-logos-dataset/e3abce1356030bda9f4a611f632d96127ae1a93a/logos/optimized/hummer.png) |
| icaur.webp | [www.icaurglobal.com](https://www.icaurglobal.com/global/images/footer/foot-logo.webp) |
| jinbei.jpg | [Cars_Data](https://raw.githubusercontent.com/utf6/Cars_Data/6ef6168838cf0ec9ebfb9442b4203e7706edbad8/Logo/83.JPG) |
| joylong.jpg | [Cars_Data](https://raw.githubusercontent.com/utf6/Cars_Data/6ef6168838cf0ec9ebfb9442b4203e7706edbad8/Logo/151.JPG) |
| juneyao.png | [prod-tsp-jixiangev.oss-cn-shanghai.aliyuncs.com](https://prod-tsp-jixiangev.oss-cn-shanghai.aliyuncs.com/front-prod/new-web/common/Logo%402x.png) |
| ldv.png | [ldvsouthafrica.co.za](https://ldvsouthafrica.co.za/wp-content/uploads/2024/05/cropped-Ldv-Logo-copy.png) |
| lepas.png | [www.lepasinternational.com](https://www.lepasinternational.com/data/tms/website/html/images/logo.png) |
| maybach.png | [car-logos-dataset](https://raw.githubusercontent.com/filippofilip95/car-logos-dataset/e3abce1356030bda9f4a611f632d96127ae1a93a/logos/optimized/maybach.png) |
| meiya.png | Red Meiya emblem traced from the reference supplied by the TradeAPP owner on 16 December 2026. Transparent 256 px PNG for the picker. |
| noble.png | [car-logos-dataset](https://raw.githubusercontent.com/filippofilip95/car-logos-dataset/e3abce1356030bda9f4a611f632d96127ae1a93a/logos/optimized/noble.png) |
| saab.png | [car-logos-dataset](https://raw.githubusercontent.com/filippofilip95/car-logos-dataset/e3abce1356030bda9f4a611f632d96127ae1a93a/logos/optimized/saab.png) |
| seat.png | [car-logos-dataset](https://raw.githubusercontent.com/filippofilip95/car-logos-dataset/e3abce1356030bda9f4a611f632d96127ae1a93a/logos/optimized/seat.png) |
| secma.jpg | [www.secma-performance.fr](https://www.secma-performance.fr/wp-content/uploads/2020/04/Logo-Secma.jpg) |
| tvr.png | [car-logos-dataset](https://raw.githubusercontent.com/filippofilip95/car-logos-dataset/e3abce1356030bda9f4a611f632d96127ae1a93a/logos/optimized/tvr.png) |
| zx-auto.jpg | [Cars_Data](https://raw.githubusercontent.com/utf6/Cars_Data/6ef6168838cf0ec9ebfb9442b4203e7706edbad8/Logo/74.JPG) |
| Riddara path in pickLogos.ts | [Riddara wordmark](https://www.riddara.com/-/media/images/header/logo-update/left-logo-black.svg) |

The South African [Colt bakkie](https://www.cars.co.za/usedcars/Double-Cab-Bakkie/Mitsubishi/Colt/) uses the Mitsubishi badge. [DFM](https://dfsk.motordeal.co.za/about-dfsk/index.html) uses the Dongfeng badge. Both retain distinct catalogue names and votes. A named bubble without an emblem is the fallback for an unconfirmed badge. Keep new artwork separate from the versioned report manifest.
