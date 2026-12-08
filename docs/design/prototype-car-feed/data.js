/* Sample data for the Car Feed prototype. Every car, plate, person and amount is made up. */
const PH = {
  hilux:  ["assets/photos/hilux-white.jpg", "Ed Wingate"],
  x3:     ["assets/photos/x3.jpg", "Vladyslav Cherkasenko"],
  merc:   ["assets/photos/merc.jpg", "Artur Kulagin"],
  ranger: ["assets/photos/ranger.jpg", "Cassiano K. Wehr"],
  polo:   ["assets/photos/polo.jpg", "Tiger Ellis Oatley-Summers"],
  swift:  ["assets/photos/swift.jpg", "Vignesh Rajendran"],
};
/* more stock angles per model, for the desktop gallery (Unsplash) */
const GAL = {
  hilux:  [["hilux-rear", "Rear", "Sorin Basangeac"], ["hilux-int", "Interior", "Russel Bailo"]],
  x3:     [["x3-rear", "Rear", "Maurice Schindler"], ["x3-int", "Interior", "Maurice Schindler"]],
  merc:   [["merc-rear", "Rear", "Freddy Kearney"], ["merc-int", "Interior", "Benjamin Zhao"]],
  ranger: [["ranger-rear", "Rear", "Janusz Walczak"], ["ranger-int", "Interior", "Michael Odida"]],
  polo:   [["polo-side", "Driver's side", "proudlyswazi"], ["polo-rear", "Rear", "Ashish Ahlawat"]],
  swift:  [["swift-side", "Driver's side", "Angelo Moleele"], ["swift-park", "Passenger side", "Václav Pechar"]],
};
const SHOTS = ["Front quarter", "Front", "Driver's side", "Passenger side", "Rear", "Interior"];
const TODAY = new Date(2026, 11, 6, 21, 0);
const H = 3600e3, D = 24 * H;

function seed() {
  const ago = ms => TODAY.getTime() - ms;
  const ahead = ms => TODAY.getTime() + ms;
  return {
    v: 3,
    session: false,
    me: {
      first: "Dave", last: "Naidoo", email: "dave@northcliff.example.com", phone: "082 555 0142",
      title: "Used car manager", role: "Manager · gives cover", dealership: "Northcliff Motors",
      company: "Northcliff Motors (Pty) Ltd", vat: "4120 238 776", contact: "", website: "",
      street: "14 Beyers Naudé Dr", suburb: "Northcliff", city: "Johannesburg", postcode: "2195",
    },
    notify: { newCover: true, waiting: true, valuation: true, weekly: false },
    passkeys: [], mfa: false, referral: "NORTH-4471", referred: 3,
    mine: [
      { id: "TA-24817", p: "hilux", year: 2019, make: "Toyota", model: "Hilux", deriv: "2.8 GD-6 Raider", body: "Bakkie",
        plate: "CA 482-913", vin: "AHTKB3CD702614573", engine: "2GD-C512837", colour: "White", fuel: "Diesel", gearbox: "Manual",
        km: 84200, province: "Western Cape", cond: "Very good", service: "Full, with agents", submitted: ago(8 * D), status: "call",
        extras: "Canopy, Tow bar, Nudge bar", panels: "Bonnet (scratches), Left front door (180 microns)",
        tu: { list: 656000, trade: 312000, retail: 359000 }, range: [300000, 330000], recon: [["Bodywork", "Rear bumper scuff", 3800], ["Tyres", "Front pair", 3000]],
        covers: [
          { who: "Sipho Ndlovu", dealer: "McCarthy Toyota Centurion", region: "Gauteng", amt: 338000, at: ago(2 * H), exp: ago(2 * H) + 14 * D, phone: "082 555 0142" },
          { who: "Annelie van Wyk", dealer: "CMH Toyota Umhlanga", region: "KwaZulu-Natal", amt: 331500, at: ago(5 * H), exp: ago(5 * H) + 14 * D, phone: "083 555 0198" },
          { who: "Kagiso Molefe", dealer: "Hatfield Auto Rosslyn", region: "Gauteng", amt: 322000, at: ago(13 * D + 8 * H), exp: ago(13 * D + 8 * H) + 14 * D, phone: "072 555 0117" },
        ], buyin: 305000, outcome: null },
      { id: "TA-24830", p: "x3", year: 2022, make: "BMW", model: "X3", deriv: "xDrive20d M Sport", body: "SUV",
        plate: "JK 42 LP GP", vin: "WBA7X1105N9K40817", engine: "B47D20B4471", colour: "Black", fuel: "Diesel", gearbox: "Automatic",
        km: 41900, province: "Gauteng", cond: "Excellent", service: "Full, with agents", submitted: ago(5 * D), status: "call",
        tu: { list: 1180000, trade: 702000, retail: 781000 }, range: [690000, 730000], recon: [["Detailing", "Interior valet", 1200]],
        covers: [
          { who: "Nomvula Khumalo", dealer: "Khumalo Motors", region: "KwaZulu-Natal", amt: 726000, at: ago(1 * H), exp: ago(1 * H) + 14 * D, phone: "071 555 0164" },
          { who: "Pieter Botha", dealer: "Botha BMW Pretoria", region: "Gauteng", amt: 718000, at: ago(9 * H), exp: ago(9 * H) + 14 * D, phone: "084 555 0103" },
          { who: "Lerato Dlamini", dealer: "Dlamini Auto", region: "Gauteng", amt: 709000, at: ago(2 * D), exp: ago(2 * D) + 14 * D, phone: "079 555 0121" },
          { who: "Wynand Coetzee", dealer: "WC Cars Bellville", region: "Western Cape", amt: 700000, at: ago(3 * D), exp: ago(3 * D) + 14 * D, phone: "082 555 0177" },
        ], buyin: null, outcome: null },
      { id: "TA-24822", p: "merc", year: 2017, make: "Mercedes-Benz", model: "C200", deriv: "AMG Line", body: "Sedan",
        plate: "ND 123-456", vin: "WDD2050422F591204", engine: "27492031558", colour: "Black", fuel: "Petrol", gearbox: "Automatic",
        km: 118400, province: "KwaZulu-Natal", cond: "Good", service: "Partial", submitted: ago(10 * D), status: "call",
        tu: { list: 0, trade: 268000, retail: 309000 }, range: [255000, 280000], recon: [["Bodywork", "Bonnet stone chips", 2600], ["Mechanical", "Brake pads", 2100]],
        covers: [{ who: "Wynand Coetzee", dealer: "WC Cars Bellville", region: "Western Cape", amt: 271000, at: ago(4 * D), exp: ago(4 * D) + 14 * D, phone: "082 555 0177" }],
        buyin: null, outcome: null },
      { id: "TA-24834", p: "swift", year: 2020, make: "Suzuki", model: "Swift", deriv: "1.2 GL", body: "Hatchback",
        plate: "CY 77-310", vin: "MA3ZC83S5LD412907", engine: "K12M1844721", colour: "White", fuel: "Petrol", gearbox: "Manual",
        km: 61000, province: "Western Cape", cond: "Very good", service: "Full, with agents", submitted: ago(3 * D), status: "valuing",
        tu: { list: 0, trade: 142000, retail: 168000 }, range: [135000, 150000], recon: [], covers: [], buyin: null, outcome: null },
      { id: "TA-24852", p: "polo", year: 2018, make: "Volkswagen", model: "Polo", deriv: "1.0 TSI Comfortline", body: "Hatchback",
        plate: "HX 19 TT GP", vin: "AAVZZZAWZJU051887", engine: "DKL091422", colour: "White", fuel: "Petrol", gearbox: "Manual",
        km: 88500, province: "Gauteng", cond: "Good", service: "Full, agents and non-agents", submitted: ago(4 * D), status: "valuing",
        tu: { list: 0, trade: 171000, retail: 198000 }, range: [160000, 178000], recon: [], covers: [], buyin: null, outcome: null },
      { id: "TA-24788", p: "ranger", year: 2021, make: "Ford", model: "Ranger", deriv: "2.2 XL", body: "Bakkie",
        plate: "CF 55-201", vin: "6FPPXXMJ2PMB30412", engine: "QJ2RXX88412", colour: "Blue", fuel: "Diesel", gearbox: "Manual",
        km: 77200, province: "Western Cape", cond: "Very good", service: "Full, with agents", submitted: ago(21 * D), status: "done",
        tu: { list: 0, trade: 372000, retail: 421000 }, range: [360000, 385000], recon: [],
        covers: [{ who: "Thabo Mokoena", dealer: "Mokoena Motors", region: "Free State", amt: 389000, at: ago(19 * D), exp: ago(5 * D), phone: "082 555 0190" }],
        buyin: 362000, outcome: { kind: "sold", to: "Thabo Mokoena", amt: 389000, at: ago(17 * D) } },
    ],
    older: [
      { id: "TA-24611", name: "2016 Toyota Corolla 1.6 Prestige", km: 132000, submitted: ago(48 * D), valuation: 141000, top: 148000, status: "Closed" },
      { id: "TA-24590", name: "2019 Hyundai Tucson 2.0 Premium", km: 69000, submitted: ago(63 * D), valuation: 289000, top: 0, status: "No valuation" },
      { id: "TA-24512", name: "2015 VW Golf 1.4 TSI Comfortline", km: 151000, submitted: ago(140 * D), valuation: 132000, top: 139500, status: "Closed" },
    ],
    queue: [
      { id: "TA-24860", p: "ranger", year: 2021, name: "2021 Ford Ranger 2.2 XLT", plate: "CA 901-334", body: "Bakkie", km: 61500, town: "Stellenbosch", province: "Western Cape",
        cond: "Very good", service: "Full, with agents", trade: 371000, retail: 425000, covers: 2, closes: ahead(28 * H), my: null, saved: false, declined: false,
        recon: [["Tyres", "Rear pair", 3600]], vin: "6FPPXXMJ2PMC11873", colour: "Blue", gearbox: "Manual", fuel: "Diesel",
        extras: "Canopy, Tow bar, Roll bar", panels: "Rear bumper (dents), Boot or tailgate (resprayed)" },
      { id: "TA-24861", p: "merc", year: 2018, name: "2018 Mercedes-Benz C180", plate: "NU 44 KP GP", body: "Sedan", km: 98000, town: "Sandton", province: "Gauteng",
        cond: "Good", service: "Partial", trade: 268000, retail: 312000, covers: 0, closes: ahead(18 * H), my: null, saved: false, declined: false,
        recon: [["Bodywork", "Rear bumper", 3200]], vin: "WDD2050402F601118", colour: "Black", gearbox: "Automatic", fuel: "Petrol" },
      { id: "TA-24862", p: "polo", year: 2019, name: "2019 VW Polo GTI", plate: "CA 77-562", body: "Hatchback", km: 54300, town: "Cape Town", province: "Western Cape",
        cond: "Excellent", service: "Full, with agents", trade: 289000, retail: 334000, covers: 4, closes: ahead(6 * D + 2 * H), my: null, saved: false, declined: false,
        recon: [], vin: "AAVZZZAWZKU112406", colour: "White", gearbox: "Automatic", fuel: "Petrol" },
      { id: "TA-24863", p: "x3", year: 2020, name: "2020 BMW X3 sDrive18d", plate: "ND 556-110", body: "SUV", km: 72800, town: "Umhlanga", province: "KwaZulu-Natal",
        cond: "Very good", service: "Full, with agents", trade: 498000, retail: 561000, covers: 1, closes: ahead(3 * D + 11 * H), my: null, saved: false, declined: false,
        recon: [["Detailing", "Paint correction", 2400]], vin: "WBA7X5104L9B70325", colour: "Grey", gearbox: "Automatic", fuel: "Diesel" },
      { id: "TA-24864", p: "swift", year: 2021, name: "2021 Suzuki Swift 1.2 GLX", plate: "HT 08 RX GP", body: "Hatchback", km: 31900, town: "Centurion", province: "Gauteng",
        cond: "Excellent", service: "Full, with agents", trade: 158000, retail: 187000, covers: 0, closes: ahead(12 * D), my: null, saved: false, declined: false,
        recon: [], vin: "MA3ZC83S7MD551204", colour: "White", gearbox: "Manual", fuel: "Petrol" },
    ],
    given: [
      { id: "TA-24791", name: "2018 VW Polo Vivo 1.4", amt: 118000, at: ago(9 * D), result: "Lapsed" },
      { id: "TA-24803", name: "2020 Toyota Fortuner 2.4 GD-6", amt: 431000, at: ago(6 * D), result: "Accepted" },
    ],
    reports: [
      { id: "R-1041", car: "2019 Toyota Hilux 2.8 GD-6 Raider", vin: "AHTKB3CD702614573", type: "Accident & claim history", at: ago(7 * D), status: "Ready" },
      { id: "R-1044", car: "2022 BMW X3 xDrive20d M Sport", vin: "WBA7X1105N9K40817", type: "Ownership report", at: ago(5 * D), status: "Ready" },
      { id: "R-1047", car: "2018 Mercedes-Benz C180", vin: "WDD2050402F601118", type: "Accident & claim history", at: ago(2 * D), status: "Ready" },
      { id: "R-1032", car: "2017 Mercedes-Benz C200 AMG Line", vin: "WDD2050422F591204", type: "Accident & claim history", at: ago(10 * D), status: "Ready" },
    ],
    points: {
      activity: [
        { what: "Vehicle submitted · BMW X3", pts: 50, at: ago(5 * D) },
        { what: "Vehicle submitted · Toyota Hilux", pts: 50, at: ago(8 * D) },
        { what: "Cover given · VW Polo Vivo", pts: 25, at: ago(9 * D) },
        { what: "Referral · Hatfield Auto joined", pts: 500, at: ago(16 * D) },
        { what: "Opening balance", pts: 3025, at: ago(90 * D) },
      ],
      redemptions: [
        { what: "Takealot R500", code: "TK-88A1", pts: 1000, at: ago(64 * D), status: "Sent" },
        { what: "Fuel R250", code: "FL-20C7", pts: 500, at: ago(116 * D), status: "Sent" },
      ],
    },
    draft: null,
    feedback: null,
  };
}

const VOUCHERS = [["Takealot R500", 1000], ["Fuel R250", 500], ["Woolworths R1 000", 2000]];
const FAQ = [
  ["How does blind cover work?", "Dealers place a number on your vehicle without seeing anyone else's. You see every cover and choose one, or decline all."],
  ["Does TradeAPP buy my vehicle?", "No. The vehicle is valued at its TransUnion trade value. Buyers are always other dealers who place cover."],
  ["How long do covers stay open?", "Your car is in the live feed for 14 days from when you load it, and dealers can give covers until then. Covers you have stay open after that, until you record the outcome."],
  ["Who can give cover?", "Managers and pricing agents at verified dealerships."],
  ["Can I contact the dealer who covered my car?", "Yes. Every cover on your car shows the dealer's name with Call and WhatsApp, so you can talk before you accept."],
];
const CONTACT = { whatsapp: "27848819073", phone: "+27 84 881 9073", email: "dave@fourbuy.co.za", hours: "Mon–Fri 08:00–17:00 · Sat 08:00–13:00" };
const MAKES = { Toyota: ["Hilux", "Corolla Cross", "Fortuner", "Corolla"], Volkswagen: ["Polo", "Polo Vivo", "Golf", "Amarok"], Ford: ["Ranger", "EcoSport", "Everest"], BMW: ["X3", "3 Series", "X1"], "Mercedes-Benz": ["C200", "C180", "GLC 220d"], Suzuki: ["Swift", "Jimny", "Ertiga"], Hyundai: ["Tucson", "i20", "Creta"] };
const PROVINCES = ["Eastern Cape", "Free State", "Gauteng", "KwaZulu-Natal", "Limpopo", "Mpumalanga", "North West", "Northern Cape", "Western Cape"];
const DECODED = { plate: "CA 615-208", vin: "AHTKB3CD802719466", engine: "2GD-C618804", register: "RX4812W9", expiry: "03 / 2027", mm: "60070330",
  year: "2020", prod: "2020", make: "Toyota", model: "Hilux", deriv: "2.4 GD-6 Raider", colour: "White", fuel: "Diesel", gearbox: "Manual", province: "Western Cape", km: "" };
