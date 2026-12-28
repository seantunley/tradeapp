// AutoTrader's own make and model names. Lower-cased with hyphens for spaces they are its page addresses
// (/cars-for-sale/{make}/{model}), so "Range Rover Sport" is /land-rover/range-rover-sport.
// Read from the site's own list of pages on 28 Dec 2026 (#1582). siteModel.ts picks from this list and never
// guesses, so a missing name means "no adverts": check it against the site's page addresses.
export const AUTOTRADER_CATALOGUE: Record<string, string[]> = {
  Abarth: ["124 Spider", "500", "595", "695"],
  AC: ["Cobra"],
  AIM: ["Roadrunner", "S89 M3"],
  "Alfa Romeo": [
    "105 Coupe", "156", "166", "4C", "Alfetta", "Alfetta GTV", "Giulia", "Giulietta", "GT", "GTV", "GTV6", "Junior",
    "MiTo", "Spider", "Stelvio", "Tonale",
  ],
  "Ashok Leyland": ["Dost", "Partner", "Phoenix"],
  "Aston Martin": ["DB11", "DB12", "DB7", "DB9", "DBS", "DBX", "Rapide", "Vanquish", "Vantage"],
  Audi: [
    "A1", "A3", "A4", "A5", "A6", "A7", "A8", "e-tron", "e-tron GT", "Q2", "Q3", "Q5", "Q7", "Q8", "R8",
    "RS e-tron GT", "RS3", "RS4", "RS5", "RS6", "RS7", "RSQ3", "RSQ8", "S1", "S3", "S4", "S5", "S6", "S7", "S8",
    "SQ5", "SQ7", "SQ8", "TT",
  ],
  Baic: ["B30", "B40 Plus", "Beijing X55", "D20", "X25"],
  Bajaj: ["Qute"],
  Bentley: ["Arnage", "Bentayga", "Continental", "Flying Spur", "MK Vi", "Turbo"],
  Birkin: ["Lotus"],
  BMW: [
    "1 Series", "2 Series", "2 Series Active Tourer", "3 Series", "4 Series", "5 Series", "5 Series Gran Turismo",
    "6 Series", "6 Series Gran Turismo", "7 Series", "8 Series", "Alpina", "i3", "i4", "i5", "i7", "i8", "Isetta",
    "iX", "iX1", "iX2", "iX3", "M2", "M3", "M4", "M5", "M6", "M8", "X1", "X2", "X3", "X4", "X5", "X6", "X7", "XM",
    "Z3", "Z4",
  ],
  BYD: [
    "Atto 2", "Atto 3", "Atto 8", "Dolphin", "Dolphin Surf", "Seal", "Sealion 5", "Sealion 6", "Sealion 7", "Shark 6",
  ],
  Changan: ["Alsvin", "CS75 Pro", "Deepal S05", "Deepal S07", "Hunter", "Star", "Uni S"],
  Chery: [
    "J1", "J2", "J3", "Q", "QQ3", "Tiggo", "Tiggo 4 Pro", "Tiggo 7", "Tiggo 7 Pro", "Tiggo 8", "Tiggo 8 Pro",
    "Tiggo 9", "Tiggo Cross",
  ],
  Chevrolet: [
    "Apache", "Aveo", "Bel Air", "C10", "Camaro", "Captiva", "Corsa Utility", "Corvette", "Coupe", "Cruze",
    "El Camino", "Lumina", "Optra", "Orlando", "Sonic", "Spark", "Spark Lite", "Ss", "Suburban", "Trailblazer",
    "Utility",
  ],
  Chrysler: ["300C", "Grand Voyager", "Voyager"],
  Citroen: [
    "2CV", "Aircross", "Basalt", "Berlingo", "C1", "C2", "C3", "C3 Aircross", "C4", "C4 Aircross", "C4 Cactus",
    "C4 Picasso", "C5", "C5 Aircross", "DS", "DS3", "DS4", "DS5", "Light 15",
  ],
  CMC: ["Plutus"],
  Daihatsu: ["Charade", "Materia", "Sirion", "Terios"],
  Datsun: ["120Y", "1400", "GO", "Go And"],
  Dayun: ["DY3"],
  DFSK: ["C35", "K01S", "Mini"],
  Dodge: ["Caliber", "Journey", "Ram"],
  Dongfeng: ["007", "Box", "Vigo"],
  FAW: ["V2", "V5", "Bestune T77"],
  Ferrari: [
    "12CILINDRI", "246", "250", "296", "308", "328", "348", "355", "365", "456", "458", "488", "512", "550", "599",
    "612 Scaglietti", "812", "California", "Dino", "F430", "F8", "Ff", "GTC4LUSSO", "Mondial", "Portofino",
    "Purosangue", "Roma", "SF90", "Testarossa",
  ],
  Fiat: [
    "500", "500L", "500X", "Doblo", "Ducato", "Fiorino", "Fullback", "Palio", "Panda", "Punto", "Qubo", "Seicento",
    "Siena", "Tipo", "Uno",
  ],
  Ford: [
    "3 Window", "B-Max", "Bantam", "Corsair", "Cortina", "Courier", "EcoSport", "Escort", "Everest", "Excursion",
    "F Series", "F100", "F150", "F250", "Fairlane", "Fairmont", "Fiesta", "Figo", "Focus", "Fusion",
    "Grand Tourneo Connect", "GT40", "Ikon", "KA", "Kuga", "Laser", "Model T", "Mustang", "Puma", "Ranger",
    "Sapphire", "Sierra", "Tanus P7", "Telstar", "Territory", "Tourneo Connect", "Tourneo Custom", "Transit",
    "Transit Connect", "Transit Custom",
  ],
  Foton: [
    "Asambe", "Eview", "Miler", "Miler Lite", "Truckmate", "Tunland", "Tunland G7", "Tunland V7", "Tunland V9",
    "View",
  ],
  GAC: ["Emkoo", "GS3 Emzoom", "M8"],
  Geely: ["Coolray", "E2", "E5", "Emgrand", "LC", "MK", "Riddara"],
  GWM: [
    "Florid Cross", "H5", "H6", "M4", "Multi Wagon", "Ora 03", "Ora 5", "P-Series", "P300", "P500", "Steed",
    "Steed 5", "Steed 5E", "Steed 6", "Tank 300", "Tank 500",
  ],
  Haval: ["H1", "H2", "H6", "H6 C", "H6 GT", "H7", "H9", "Jolion", "Jolion Max", "Jolion Pro"],
  Hino: [],
  Honda: [
    "Accord", "Amaze", "Ballade", "BR-V", "Brio", "Civic", "CR-V", "CR-Z", "Elevate", "Fit", "FR-V", "HR-V", "Jazz",
    "Mobilio", "NSX", "S2000", "WR-V",
  ],
  Hummer: ["H3"],
  Hyundai: [
    "Accent", "Alcazar", "Atos", "Atos Prime", "Creta", "Elantra", "Exter", "Getz", "Grand Creta", "Grand i10", "H-1",
    "H-100", "i10", "i20", "i30", "ix35", "Kona", "Matrix", "Palisade", "Santa Fe", "Sonata", "Staria", "Tiburon",
    "Tucson", "Veloster", "Venue",
  ],
  iCaur: ["03T", "V23", "V27"],
  Ineos: ["Grenadier"],
  Infiniti: ["EX", "FX", "G", "Q50", "Q70", "QX50", "QX70", "QX80"],
  Isuzu: ["D-Max", "D Max Gen 6", "Frontier", "KB", "mu-X"],
  Iveco: ["Daily"],
  JAC: ["T6", "T8", "T9", "X200"],
  Jaecoo: ["J5", "J7"],
  Jaguar: [
    "E-Pace", "E Type", "F-Pace", "F-Type", "I-Pace", "Mark 2", "S-Type", "X-Type", "XE", "XF", "XJ", "XJ6", "XJR",
    "Xjsc", "XK",
  ],
  Jeep: ["Cherokee", "Commander", "Compass", "Gladiator", "Grand Cherokee", "Patriot", "Renegade", "Wrangler"],
  Jetour: ["Dashing", "T1", "T2", "X70", "X70 Plus"],
  Jinbei: ["Haise"],
  JMC: ["Boarding", "Carrying", "Carrying Plus", "Grand Avenue", "Landwind 5", "Vigus", "Vigus Pro"],
  JY: ["Air"],
  Kia: [
    "Carens", "Carnival", "Cerato", "Grand Sedona", "K2500", "K2700", "Optima", "Pegas", "Picanto", "Rio", "Sedona",
    "Seltos", "Sonet", "Sorento", "Soul", "Sportage", "Stinger", "Tasman",
  ],
  Lamborghini: ["Aventador", "Gallardo", "Huracan", "Revuelto", "Urus"],
  "Land Rover": [
    "109", "Defender", "Discovery", "Discovery 3", "Discovery 4", "Discovery Sport", "Freelander", "Freelander 2",
    "Range Rover", "Range Rover Evoque", "Range Rover Sport", "Range Rover Velar", "Series I", "Series II",
    "Series IIA",
  ],
  LDV: ["D90", "G10", "T60", "Terron 9"],
  Leapmotor: ["B10", "C10"],
  Lepas: ["L4", "L6"],
  Lexus: ["CT", "ES", "GS", "GX", "IS", "LC", "LS", "LX", "NX", "RC", "RX", "RZ", "UX"],
  Lotus: ["Elan", "Emira", "Model 7"],
  Mahindra: [
    "Bolero", "Genio", "KUV100", "KUV100 Nxt", "Pik-Up", "Quanto", "Scorpio", "Scorpio-N", "Scorpio Pik Up", "Thar",
    "TUV300", "XUV 3XO", "XUV300", "XUV500", "XUV700", "Xylo",
  ],
  Maserati: [
    "Ghibli", "GranCabrio", "Gransport", "GranTurismo", "Grecale", "Kyalami", "Levante", "MC20", "Quattroporte",
  ],
  Mazda: [
    "323", "626", "B2500", "B2600", "BT-50", "CX-3", "CX-30", "CX-5", "CX-60", "CX 7", "Drifter", "Etude", "Mazda2",
    "Mazda3", "Mazda5", "Mazda6", "MX-5", "RX 7", "RX-8",
  ],
  Mclaren: ["570", "600LT", "650S", "720S", "750S", "765", "Artura", "GT", "MP4 12C"],
  "Mercedes-AMG": [
    "A-Class", "C-Class", "CLA", "CLE", "CLS", "E-Class", "EQE Sedan", "G-Class", "GLA", "GLB", "GLC", "GLE", "GLS",
    "GT", "S-Class", "SL", "SLC", "SLK",
  ],
  "Mercedes-Benz": [
    "190", "190 E", "200", "200D W110", "220", "220S", "230", "230 E W123", "230 SL", "230E", "230S", "280", "280 SL",
    "280S", "450", "450 Se", "500 Sec", "500 SL", "A-Class", "B-Class", "C-Class", "CL", "CLA", "CLC", "CLE", "CLK",
    "CLS", "E-Class", "EQA", "EQB", "EQC", "EQE Sedan", "EQE SUV", "EQS Sedan", "EQV", "G-Class", "Gelandewagen",
    "GL", "GLA", "GLB", "GLC", "GLE", "GLS", "ML", "R-Class", "S-Class", "SL", "SLC", "SLK", "SLS AMG", "Sprinter",
    "SSK", "Unimog", "V-Class", "Viano", "Vito", "W111", "X-Class",
  ],
  "Mercedes-Maybach": ["62", "GLS", "S-Class"],
  MG: ["Cyberster", "HS", "MG3", "MG6", "Mga", "MGB", "Mgf", "TF", "ZS", "ZS Pro"],
  Mini: ["Aceman", "Clubman", "Convertible", "Cooper", "Countryman", "Coupe", "Hatch", "Paceman"],
  Mitsubishi: [
    "3000", "ASX", "Colt", "Destinator", "Eclipse Cross", "L300", "Lancer", "Lcv", "Mirage", "Outlander",
    "Outlander Sport", "Pajero", "Pajero Sport", "Triton", "Xpander",
  ],
  Morgan: ["Plus 4", "Plus 8"],
  Nissan: [
    "1400", "300 Zx", "350Z", "370Z", "Almera", "Grand Livina", "GT-R", "Hardbody", "Juke", "Leaf", "Livina",
    "Magnite", "Micra", "Micra Active", "Murano", "Navara", "NP200", "NP300 Hardbody", "NV200", "NV350", "Pathfinder",
    "Patrol", "Qashqai", "Qashqai And 2", "Sani", "Sentra", "Skyline", "Tekton", "Terra", "Tiida", "X-Trail", "Zx",
  ],
  Omoda: ["C5", "C7", "C9"],
  Opel: [
    "Adam", "Astra", "Combo", "Corsa", "Corsa Lite", "Corsa Utility", "Crossland", "Crossland X", "Grandland",
    "Grandland X", "Kadett", "Meriva", "Mokka", "Mokka X", "Monza", "Senator", "Vivaro", "Zafira",
  ],
  Peugeot: [
    "1007", "107", "108", "2008", "203", "207", "208", "3008", "307", "308", "407", "5008", "508", "Boxer",
    "Landtrek", "Partner", "RCZ",
  ],
  Porsche: [
    "356", "550", "718", "718 Boxster", "718 Cayman", "911", "924", "928", "944", "Boxster", "Carrera", "Cayenne",
    "Cayman", "Macan", "Panamera", "Taycan",
  ],
  Proton: ["Saga", "X50", "X70", "X90"],
  Renault: [
    "Captur", "Clio", "Duster", "Fluence", "Kadjar", "Kangoo", "Kiger", "Koleos", "Kwid", "Laguna", "Logan", "Megane",
    "Modus", "Sandero", "Scenic", "Trafic", "Triber", "Twingo",
  ],
  "Rolls-Royce": ["Corniche", "Cullinan", "Ghost", "Phantom", "Phantom II", "Silver", "Spectre", "Wraith"],
  Smart: ["ForFour", "ForTwo"],
  Ssangyong: ["Actyon Sports", "Korando", "Rexton", "Rodius"],
  Subaru: ["BRZ", "Crosstrek", "Forester", "Impreza", "Legacy", "Outback", "Tribeca", "WRX", "XV"],
  Suzuki: [
    "Across", "Alto", "Baleno", "Carry", "Celerio", "Ciaz", "Dzire", "Eeco", "Ertiga", "Fronx", "Grand Vitara",
    "Ignis", "Jimny", "Kizashi", "S-Presso", "Super Carry", "Swift", "SX4", "Vitara", "Vitara Brezza", "XL6",
  ],
  Tata: [
    "Bolt", "Curvv", "Harrier", "Indica", "Indica Vista", "Indigo", "Osprey", "Punch", "Super Ace", "Telcoline",
    "Tiago", "Vista", "Worker", "Xenon",
  ],
  Toyota: [
    "86", "Agya", "Auris", "Avanza", "Avensis", "Aygo", "bZ4X", "C-HR", "Camry", "Condor", "Conquest", "Corolla",
    "Corolla Cross", "Corolla Quest", "Corolla Verso", "Cressida", "Dyna", "Etios", "FJ Cruiser", "Fortuner",
    "GR Corolla", "GR Supra", "GR Yaris", "GR86", "Hiace", "Hilux", "Innova", "Land Cruiser", "Land Cruiser 100",
    "Land Cruiser 105", "Land Cruiser 200", "Land Cruiser 300", "Land Cruiser 70", "Land Cruiser 70 Series",
    "Land Cruiser 76", "Land Cruiser 78", "Land Cruiser 79", "Land Cruiser 80", "Land Cruiser FJ",
    "Land Cruiser Prado", "Mr 2", "Prius", "Quantum", "RAV4", "Rumion", "Runx", "Rush", "Stallion", "Starlet",
    "Starlet Cross", "Supra", "Supra MK4 Sz", "Tazz", "Urban Cruiser", "Verso", "Vitz", "Yaris",
  ],
  Volkswagen: [
    "Amarok", "Arteon", "Beach Buggy", "Beetle", "Caddy", "California", "Caravelle", "CC", "Citi", "Crafter",
    "Cross Polo", "Eos", "Golf", "Golf SV", "Jetta", "Karmann", "Kombi", "Microbus", "Passat", "Polo", "Polo Vivo",
    "Scirocco", "T-Cross", "T-Roc", "T1", "Taigo", "Tayron", "Tiguan", "Tiguan Allspace", "Touareg", "Touran",
    "Transporter", "Type 181", "Up!",
  ],
  Volvo: [
    "C30", "C40", "C70", "EC40", "ES90", "EX30", "EX90", "S40", "S60", "S90", "V40", "V40 Cross Country", "V60",
    "V60 Cross Country", "V90", "XC40", "XC60", "XC70", "XC90",
  ],
};

/** Sorted list of AutoTrader-canonical make labels. */
export const AUTOTRADER_MAKES: string[] = Object.keys(AUTOTRADER_CATALOGUE).sort();

// Normalise a string for loose comparison: lowercase, replace hyphens/
// underscores with spaces, collapse whitespace. Used to make our
// lookups tolerant of Kredo/dealer-typed variants (`A-CLASS` vs
// `A-Class`, `MERCEDES BENZ` vs `Mercedes-Benz`, `RAV4` vs `Rav4`).
function normKey(s: string): string {
  return s
    .toLowerCase()
    .replace(/[-_/]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

/**
 * Case-insensitive lookup for a make. Handles common Kredo/dealer
 * aliases (`"LAND ROVER"` → `"Land Rover"`, `"VW"` → `"Volkswagen"`,
 * `"MINI"` → `"Mini"`, etc.).
 */
export function resolveAtMake(raw?: string | null): string | null {
  if (!raw) return null;
  const s = String(raw).trim();
  if (!s) return null;

  // 1. Direct hit (respect the canonical casing).
  for (const key of AUTOTRADER_MAKES) {
    if (key.toLowerCase() === s.toLowerCase()) return key;
  }

  // 2. Common aliases.
  const aliases: Record<string, string> = {
    vw: "Volkswagen",
    volkswagon: "Volkswagen",
    "mercedes benz": "Mercedes-Benz",
    "mercedes-benz": "Mercedes-Benz",
    mercedes: "Mercedes-Benz",
    landrover: "Land Rover",
    "land-rover": "Land Rover",
    "range rover": "Land Rover",
    "great wall motors": "GWM",
    "great wall": "GWM",
    greatwall: "GWM",
    mini: "Mini",
    "mini cooper": "Mini",
    kia: "Kia",
    KIA: "Kia",
    "alfa romeo": "Alfa Romeo",
    alfaromeo: "Alfa Romeo",
    "gac motor": "GAC",
    riddara: "Geely",
  };
  const alias = aliases[s.toLowerCase()] || aliases[s.toUpperCase()];
  if (alias) return alias;

  // 3. Loose match — strip punctuation / whitespace and compare.
  const target = normKey(s);
  for (const key of AUTOTRADER_MAKES) {
    if (normKey(key) === target) return key;
  }
  return null;
}

/**
 * Convert a make/model label to an AutoTrader-canonical URL slug —
 * lowercase, hyphenated, URL-safe. Preserves numbers and
 * intra-name hyphens.
 *
 * Examples:
 *   "Mercedes-Benz" -> "mercedes-benz"
 *   "A-Class"       -> "a-class"
 *   "3 Series"      -> "3-series"
 *   "Corolla Cross" -> "corolla-cross"
 *   "C-HR"          -> "c-hr"
 *   "RAV4"          -> "rav4"
 *   "Range Rover Sport" -> "range-rover-sport"
 */
export function atSlug(label: string): string {
  return label
    .trim()
    .toLowerCase()
    .replace(/[/\\]+/g, "-")   // slashes → hyphens
    .replace(/\s+/g, "-")       // spaces → hyphens
    .replace(/[^a-z0-9!-]/g, "") // the site keeps the "!" of "up!"
    .replace(/-{2,}/g, "-")     // collapse runs of hyphens
    .replace(/^-+|-+$/g, "");   // trim leading / trailing hyphens
}
