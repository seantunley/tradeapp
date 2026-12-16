# Additional make badges for Give cover

The [static mapping](../../src/redesign/give/pickLogos.ts) uses local files. The catalogue controls which makes appear. Each badge identifies a vehicle make and belongs to its respective owner. No artwork is retrieved from other sites at runtime.

The SEAT, LDV and Maybach PNGs are downscaled to a maximum edge of 256 pixels for the picker. The source artwork and its aspect ratio are preserved.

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
| noble.png | [car-logos-dataset](https://raw.githubusercontent.com/filippofilip95/car-logos-dataset/e3abce1356030bda9f4a611f632d96127ae1a93a/logos/optimized/noble.png) |
| saab.png | [car-logos-dataset](https://raw.githubusercontent.com/filippofilip95/car-logos-dataset/e3abce1356030bda9f4a611f632d96127ae1a93a/logos/optimized/saab.png) |
| seat.png | [car-logos-dataset](https://raw.githubusercontent.com/filippofilip95/car-logos-dataset/e3abce1356030bda9f4a611f632d96127ae1a93a/logos/optimized/seat.png) |
| secma.jpg | [www.secma-performance.fr](https://www.secma-performance.fr/wp-content/uploads/2020/04/Logo-Secma.jpg) |
| tvr.png | [car-logos-dataset](https://raw.githubusercontent.com/filippofilip95/car-logos-dataset/e3abce1356030bda9f4a611f632d96127ae1a93a/logos/optimized/tvr.png) |
| zx-auto.jpg | [Cars_Data](https://raw.githubusercontent.com/utf6/Cars_Data/6ef6168838cf0ec9ebfb9442b4203e7706edbad8/Logo/74.JPG) |
| Riddara path in pickLogos.ts | [Riddara wordmark](https://www.riddara.com/-/media/images/header/logo-update/left-logo-black.svg) |

The South African [Colt bakkie](https://www.cars.co.za/usedcars/Double-Cab-Bakkie/Mitsubishi/Colt/) uses the Mitsubishi badge. [DFM](https://dfsk.motordeal.co.za/about-dfsk/index.html) uses the Dongfeng badge. Both retain distinct catalogue names and votes. A named bubble without an emblem is the fallback for an unconfirmed badge. Keep new artwork separate from the versioned report manifest.
