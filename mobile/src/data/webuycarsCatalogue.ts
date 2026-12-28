// WeBuyCars' own make and model names, exactly as its search spells them: the search is case-sensitive ("KIA", "A Class").
// Read from the site's own filter lists on 28 Dec 2026 (#1582), plus names from the June list for cars it has none of
// today. siteModel.ts picks from this list and never guesses, so a missing name means "no adverts": check it
// against the site's filter list. The server adds the site's other names for the same car
// (backend/services/webuycars_models.py).
export const WEBUYCARS_CATALOGUE: Record<string, string[]> = {
  Abarth: ["500/695"],
  "Alfa Romeo": ["156", "Giulia", "Giulietta", "GT", "MiTO", "Stelvio", "Tonale"],
  "Aston Martin": ["Vantage"],
  Audi: [
    "100", "A1", "A3", "A3 Sportback", "A4", "A4 Allroad", "A5", "A6", "A7", "A8", "Q2", "Q3", "Q5", "Q7", "Q8", "R8",
    "RS3", "RS4", "RS5", "S3", "S4", "S5", "TT",
  ],
  Baic: ["B30", "B40", "D20", "X25", "X55"],
  Bajaj: ["Avenger"],
  Bentley: ["Continental"],
  BMW: [
    "1 Series", "1 Series (f40)", "2 Series", "2 Series Active Tour", "2 Series Gran Coupe", "3 Series",
    "3 Series (g80)", "3 Series GT", "4 Series", "4 Series Gran Coupe", "5 Series", "6 Series", "7 Series",
    "8 Series", "C", "F Series", "G Series", "GT", "i3", "K Series", "M3", "M5", "M6",
    "R 1150 / R 1200 / R 1250 / R Nine T/ R18", "R Series", "R1250", "S Series", "X1", "X2", "X3", "X4", "X5", "X5 M",
    "X6", "X7", "Z3", "Z4",
  ],
  "Brandt Brv": ["S 89"],
  BYD: ["Atto 3", "Dolphin", "Dolphin Surf", "Sealion", "Sealion 5", "Sealion 7", "Shark"],
  "C.a.m": ["Rhino"],
  Changan: ["Star"],
  Chery: ["Omoda", "QQ3", "Tiggo", "Tiggo 4", "Tiggo 4 Pro", "Tiggo 7", "Tiggo 8 PRO", "Tiggo Cross"],
  Chevrolet: [
    "Aveo", "Captiva", "Commodore", "Corsa Utility", "Cruze", "Lumina", "Optra", "Orlando", "Sonic", "Spark",
    "Trailblazer", "Utility",
  ],
  Chrysler: ["300c", "Grand Voyager"],
  Citroen: ["C1", "C2", "C3", "C4", "C5", "Dispatch", "Relay"],
  Daihatsu: ["Charade", "Copen", "Gran MAX", "Sirion", "Terios"],
  Datsun: ["GO", "GO +"],
  Dayun: ["DY3"],
  Dodge: ["Caliber", "Journey"],
  Dongfeng: ["BOX"],
  FAW: ["11 Series", "15 Series", "28 Series", "6 Series", "8 Series", "Tiger", "V2"],
  Fiat: [
    "500", "500x", "Doblo", "Ducato", "Fiorino", "Fullback", "Grande Punto", "Palio", "Panda", "Punto", "Qubo",
    "Siena", "Strada", "Tipo", "UNO",
  ],
  Ford: [
    "4000", "B-MAX", "Bantam", "Capri", "Cortina Bakkie", "Courier", "Ecosport", "Escort", "Everest", "F250",
    "Falcon", "Fiesta", "Figo", "Focus", "Fusion", "Ikon", "KA", "Kuga", "Laser", "LNT", "Mondeo", "Mustang", "Puma",
    "Ranger", "Sierra", "Territory", "Tourneo", "Tourneo Connect", "Transit", "Triton",
  ],
  Foton: ["Truck Mate", "Tunland", "View CS2"],
  "Gac Motor": ["GS3"],
  Geely: ["CK", "Emgrand", "LC"],
  GWM: [
    "C30", "C50", "CB", "Florid", "H5", "H6", "Hover", "M4", "P-Series", "P500", "Steed", "Steed 5", "Tank 300",
    "Tank 500",
  ],
  Haval: ["H1", "H2", "H6", "H7", "H9", "Jolion"],
  Hino: ["15 Series", "200 Series", "300 Series", "500 Series"],
  Honda: [
    "750", "Accord", "ACE", "Africa Twin", "Amaze", "Ballade", "BR-V", "Brio", "CB", "CBF", "CBR", "Civic", "CR-V",
    "CR-Z", "CRF", "CRV", "Elevate", "FIT", "FR-V", "HR-V", "Insight", "Jazz", "Mobilio", "NC", "Nx500", "Steed",
    "TRX", "VFR", "VTX", "WR-V", "XL", "XR", "XRL",
  ],
  Hummer: ["H3"],
  Hyundai: [
    "Accent", "Atos", "Atos/Atoz", "Creta", "Elantra", "EX-8", "Exter", "Getz", "Grand Creta", "H-1", "H1", "H100",
    "HD 72", "i10", "i20", "i30", "I30n", "iX35", "Kona", "Matrix", "Palisade", "Santa-FE", "Sonata", "Staria",
    "Terracan", "Tiburon", "Tucson", "Veloster", "Venue",
  ],
  Ineos: ["Grenadier"],
  Infiniti: ["EX", "FX/QX70", "G", "M", "Q50", "Qx80"],
  Isuzu: [
    "1400", "D-MAX", "FRR", "FSR", "FTR", "FVM", "FXZ", "JCR", "KB", "MU-X", "N Series", "NLR", "NMR", "NMR 250",
    "NPR 275", "NQR 500",
  ],
  Iveco: ["Daily"],
  JAC: ["N56", "T6", "T8", "T9", "X200"],
  Jaecoo: ["J5", "J7"],
  Jaguar: ["E-Pace", "F-Pace", "F-Type", "I-Pace", "S-Type", "X-Type", "XE", "XF", "XJ", "XJ6", "XK8", "XKR"],
  Jeep: ["Cherokee", "Compass", "Gladiator", "Grand Cherokee", "Patriot", "Renegade", "Srt8", "Willys", "Wrangler"],
  Jetour: ["Dashing", "T1", "T2", "X70", "X70plus"],
  JMC: ["Carrying", "Landwind", "Vigus"],
  KIA: [
    "Carnival", "Cerato", "K 2500", "K 2700", "Optima", "Pegas", "Picanto", "Proceed", "RIO", "Sedona", "Seltos",
    "Shuma", "Sonet", "Sorento", "Soul", "Sportage", "Stinger",
  ],
  KTM: [
    "1090 Adventure", "1150 Adventure", "1190 Adventure", "1290 Super Adventure", "Adventure", "Duke", "RC", "SMC R",
    "Super Duke", "Super Moto", "SX", "SX-F", "XC-F", "XCF",
  ],
  "Land Rover": [
    "Defender", "Defender 110", "Defender 130", "Defender 90", "Discovery", "Discovery Sport", "Evoque", "Freelander",
    "Range Rover", "Range Rover Sport", "Velar",
  ],
  LDV: ["D90", "T60"],
  Lepas: ["L4"],
  Lexus: ["ES", "GS", "IS", "LS", "LX", "NX", "RX", "UX"],
  Mahindra: [
    "Bolero", "Genio", "KUV 100", "PIK UP", "Scorpio", "Scorpio-N", "Thar", "TUV", "XUV", "XUV 700", "Xuv300",
    "Xuv3xo",
  ],
  Maserati: ["Granturismo", "Levante", "Quattroporte"],
  Mazda: [
    "323", "626", "Astina", "B Series", "BT 50 Series", "BT-50 Series", "CX-3", "CX-30", "CX-5", "CX-60", "CX-7",
    "Etude", "Mazda 2", "Mazda 3", "Mazda 5", "Mazda 6", "MX5", "MX6", "Rustler", "RX 8", "Soho",
  ],
  "Mercedes-Benz": [
    "1113", "1726", "26 Series", "26 Series Actros", "A Class", "A Class Sedan", "B Class", "C Class",
    "C Class Coupe", "C Class Estate", "C Class Sedan", "CL Class", "CLA", "CLC Coupe", "CLK Class Cabriolet",
    "CLK Class Coupe", "CLS Class", "CLS Shooting Brake", "E Class", "E Class Cabriolet", "E Class Coupe",
    "E Class Estate", "E Class Sedan", "EQC", "G Class", "GL Class", "GLA", "GLB", "GLC", "GLE", "M Class", "ML",
    "S Class", "SL Class Cabriolet", "SLK", "SLK Class", "Sprinter", "V Class", "V250", "Viano", "Vito", "Vito BUS",
    "W115 Shape Sedan", "X-Class",
  ],
  MG: ["Cyberster", "MG ZS", "MG6", "MGB", "MGF", "TF", "ZR"],
  Mini: [
    "Clubman", "Cooper", "Cooper 5DR", "Cooper Clubman", "Cooper Convertible", "Cooper Countryman", "Cooper Coupe",
    "Cooper Paceman", "Cooper Roadster", "Leyland", "Mini ONE",
  ],
  Mitsubishi: [
    "3000GT/GTO", "ASX", "Colt", "Eclipse Cross", "L300", "Lancer", "Mirage", "Outlander", "Outlander Sport",
    "Pajero", "Pajero Sport", "Triton", "Xpander",
  ],
  Nissan: [
    "1 Tonner", "1.8 Ton", "1400", "Almera", "Cabstar", "Grand Livina", "Hardbody", "Interstar", "Juke", "Livina",
    "Magnite", "Maxima", "Maxima QX", "Micra", "Murano", "Navara", "NP200", "NV", "Nv200", "Nv350", "NV350",
    "Pathfinder", "Patrol", "Primastar/ NV 200", "Qashqai", "Sani", "Sentra", "Sentra 2013", "Skyline", "SX", "Terra",
    "Tiida", "UD", "X Trail",
  ],
  Omoda: ["C5", "C9", "Omoda"],
  Opel: [
    "Adam", "Astra", "Combo", "Corsa", "Corsa Utility", "Crossland", "Crossland X", "Grandland", "Grandland X",
    "Meriva", "Mokka", "Tigra", "Vivaro", "Zafira",
  ],
  Peugeot: [
    "107", "107 / 108", "2008", "206", "207", "208", "3008", "306", "307", "308", "406", "407", "5008", "508",
    "Boxer", "Expert", "Landtrek", "Partner", "RCZ",
  ],
  Porsche: ["911", "Boxster", "Cayenne", "Cayenne Coupe", "Cayman", "Macan", "Panamera"],
  Proton: ["GEN 2", "Saga", "X50", "X70", "X90"],
  Renault: [
    "Captur", "Clio", "Clio III", "Clio IV", "Duster", "Fluence", "Kadjar", "Kangoo", "Kiger", "Koleos", "Kwid",
    "Laguna", "Logan", "Megane", "Megane II", "Megane III", "Megane IV", "Megane RS", "Modus", "Premium", "Sandero",
    "Scenic", "Scenic II", "Scenic III", "Trafic", "Triber", "Twingo",
  ],
  Saic: ["Maxus"],
  Smart: ["Cabrio", "Coupe", "Forfour", "Fortwo"],
  Ssangyong: ["Actyon Sports", "Korando", "Musso"],
  Subaru: ["Crosstrek", "Forester", "Impreza", "Legacy", "Outback", "XV"],
  Suzuki: [
    "250", "800", "Alto", "AN", "Baleno", "Boulevard", "Celerio", "Ciaz", "DL", "DR", "DRZ", "Eeco", "Ertiga",
    "Fronx", "Grand Vitara", "GSF", "GSR", "GSX", "GSX-R", "GSX-S", "Ignis", "Jimny", "Kizashi", "RMZ", "S-Presso",
    "SJ", "Super Carry", "Swift", "SX4", "UR", "Vitara", "VZ", "XL6",
  ],
  Tata: [
    "Bolt", "Daewoo Novus", "Indica", "Indigo", "LP", "LPT", "Lpta", "Super ACE", "Telcoline", "Tiago", "Ultra",
    "Ultra 1418", "Xenon",
  ],
  Toyota: [
    "42-7FG25", "86", "Agya", "Auris", "Avanza", "Avensis", "Aygo", "C-HR", "Camry", "Condor", "Conquest", "Corolla",
    "Corolla Cross", "Corolla Quest", "Cressida", "Crown", "Dyna", "Etios", "Fortuner", "HI ACE", "Hilux", "Innova",
    "Land Cruiser", "Land Cruiser 70 Series", "Prado", "Prius", "Quantam", "Quantum", "RAV 4", "Rumion", "Runx",
    "Rush", "Stallion", "Starlet", "Tazz", "Urban Cruiser", "Venture", "Verso", "Vitz", "Yaris",
  ],
  Volkswagen: [
    "Amarok", "Arteon", "Beetle", "Caddy", "CC", "Citi", "Constellation", "Crafter", "FOX", "Golf", "Golf 3",
    "Golf 4", "Golf 5", "Golf 6", "Golf 7", "Golf 8", "Golf Bakkies", "Golf I", "Golf SV", "Jetta", "Jetta 1I",
    "Jetta 3", "Jetta 4", "Jetta 5", "Jetta 6", "Kombi AND Microbus", "Kombi D/cab", "LT", "Microbus Syncro / T4",
    "Panel VAN", "Passat", "Polo", "Polo Classic", "Polo Playa", "Polo Vivo", "Scirocco", "Sharan", "T-Cross",
    "T-ROC", "T5", "T6", "T7", "Taigo", "Tiguan", "Touareg", "Touran", "Transporter", "UP", "Volksbus",
  ],
  Volvo: [
    "850", "C30", "C70", "FH", "FM", "S40", "S60", "S80", "S90", "V40", "V50", "V60", "V70", "V90", "XC 90", "Xc40",
    "Xc60", "Xc70", "Xc90",
  ],
  Zotye: ["Nomad"],
};

/** Sorted list of WBC-canonical make labels (used by the dropdown). */
export const WEBUYCARS_MAKES: string[] = Object.keys(WEBUYCARS_CATALOGUE).sort();

// Normalise a string for loose comparison: lowercase, replace hyphens
// with spaces, collapse repeated whitespace. Used to make our lookups
// tolerant of Kredo/dealer-typed variants like "A-CLASS" vs "A Class",
// "MERCEDES BENZ" vs "Mercedes-Benz", "SANTA FE" vs "Santa-FE".
function normKey(s: string): string {
  return s
    .toLowerCase()
    .replace(/[-_/]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

/**
 * Case-insensitive lookup for a make. Handles common aliases used by
 * Kredo (`"LAND ROVER"` → `"Land Rover"`, `"VOLKSWAGEN"` →
 * `"Volkswagen"`, `"VW"` → `"Volkswagen"`, `"KIA"` → `"KIA"`,
 * `"MINI"` → `"Mini"`, etc.).
 *
 * Returns the WBC-canonical make label so the URL filter resolves to
 * the correct brand in their catalogue.
 */
export function resolveWbcMake(raw?: string | null): string | null {
  if (!raw) return null;
  const s = String(raw).trim();
  if (!s) return null;

  // 1. Direct hit (respect the canonical casing).
  for (const key of WEBUYCARS_MAKES) {
    if (key.toLowerCase() === s.toLowerCase()) return key;
  }

  // 2. Common aliases — cover Kredo's ALL-CAPS habits plus common typos
  //    dealers enter free-text.
  const aliases: Record<string, string> = {
    // Volkswagen family
    vw: "Volkswagen",
    volkswagon: "Volkswagen",
    vokswagen: "Volkswagen",
    // Mercedes family — Kredo uses both "MERCEDES-BENZ" and
    // "MERCEDES BENZ", plus dealers often just type "Mercedes".
    "mercedes benz": "Mercedes-Benz",
    "mercedes-benz": "Mercedes-Benz",
    mercedes: "Mercedes-Benz",
    // Land Rover / Range Rover (Kredo splits these; WBC groups both
    // under "Land Rover").
    landrover: "Land Rover",
    "land-rover": "Land Rover",
    "range rover": "Land Rover",
    "range-rover": "Land Rover",
    // GWM / Great Wall Motors
    "great wall motors": "GWM",
    "great wall": "GWM",
    greatwall: "GWM",
    // Case variants for makes where WBC's canonical differs from
    // TitleCase — MINI → Mini, KIA stays uppercase, Mercedes stays
    // hyphenated. Map lower-case forms explicitly so free-text hits
    // resolve.
    mini: "Mini",
    "mini cooper": "Mini",
    kia: "KIA",
    // Nissan alias
    nissan: "Nissan",
    // Emerging Chinese brands often appear in various casings
    baic: "Baic",
    "jac motors": "JAC",
    jaecoo: "Jaecoo",
    jetour: "Jetour",
    omoda: "Omoda",
    "alfa romeo": "Alfa Romeo",
    alfaromeo: "Alfa Romeo",
  };
  const alias = aliases[s.toLowerCase()];
  if (alias) return alias;

  // 3. Loose match — strip punctuation / whitespace and compare.
  const target = normKey(s);
  for (const key of WEBUYCARS_MAKES) {
    if (normKey(key) === target) return key;
  }
  return null;
}
