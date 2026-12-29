// Cars.co.za's own make and model names, exactly as its search spells them: "T-Cross" and "Tiguan Allspace" find their
// adverts, "Tiguan-Allspace" finds none. From the site's own list of the models it had for sale on 29 Dec 2026, each
// name with a hyphen read from the site's own adverts (#1607). siteModel.ts picks from this list and never guesses.
import { resolveWbcMake } from "./webuycarsCatalogue";

export const CARSCOZA_CATALOGUE: Record<string, string[]> = {
  Abarth: ["500", "595"],
  "Alfa Romeo": ["Giulia", "Giulietta", "Junior", "Spider", "Stelvio", "Tonale"],
  Arcfox: ["T1"],
  "Ashok Leyland": ["Dost", "Partner"],
  "Aston Martin": ["Vanquish", "Vantage"],
  Audi: [
    "A1", "A3", "A4", "A5", "A6", "A7", "A8", "e-tron", "Q2", "Q3", "Q5", "Q7", "Q8", "R8", "RS3", "RS4", "RS5",
    "RS6", "RS7", "RSQ3", "RSQ8", "S3", "S4", "S5", "S7", "SQ5", "SQ8", "TT",
  ],
  BAIC: ["B30", "B40", "X55"],
  Bentley: ["Bentayga", "Continental"],
  BMW: [
    "1 Series", "2 Series", "3 Series", "4 Series", "5 Series", "5 Series GT", "6 Series", "7 Series", "8 Series",
    "i3", "i7", "i8", "iX", "iX3", "M2", "M3", "M4", "M5", "M6", "M8", "X1", "X2", "X3", "X4", "X5", "X6", "X7", "XM",
    "Z3", "Z4",
  ],
  BYD: [
    "Atto 3", "Atto 8", "Atto2", "Dolphin", "Dolphin Surf", "Seal", "Sealion 5", "Sealion 6", "Sealion 7", "Shark",
  ],
  Changan: ["Alsvin", "CS75", "Deepal", "Hunter", "Star 5", "Uni-S"],
  Chery: ["Q", "QQ3", "Tiggo", "Tiggo 4 Pro", "Tiggo 7 Pro", "Tiggo 8 Pro", "Tiggo 9", "Tiggo Cross"],
  Chevrolet: [
    "Aveo", "Captiva", "Corvette", "Cruze", "Lumina", "Orlando", "Sonic", "Spark", "Trailblazer", "Utility",
  ],
  Chrysler: ["300C", "Grand Voyager"],
  Citroen: ["Basalt", "C1", "C2", "C3", "C4", "C5", "DS3"],
  Daihatsu: ["Charade", "Sirion", "Terios"],
  Datsun: ["Go", "Go+"],
  DFSK: ["Panel Van", "Pick-Up"],
  Dodge: ["Caliber", "Journey", "Ram"],
  Dongfeng: ["007", "Box", "Nammi 06"],
  FAW: ["Freight Carrier"],
  Ferrari: ["458", "488", "California", "SF90"],
  Fiat: ["500", "500L", "500X", "Doblo", "Fiorino", "Fullback", "Panda", "Punto", "Tipo", "Uno"],
  Ford: [
    "B-Max", "Bantam", "EcoSport", "Everest", "F250", "Fiesta", "Figo", "Focus", "Ikon", "Ka", "Kuga", "Mustang",
    "Puma", "Ranger", "Territory", "Tourneo Connect", "Tourneo Custom", "Transit", "Transit Connect",
    "Transit Custom",
  ],
  Foton: ["Miler", "Truck Mate", "Tunland", "View"],
  GAC: ["EMKOO", "GS3 Emzoom", "M8"],
  Geely: ["Coolray", "E2", "E5", "E5 EM-i", "Riddara"],
  GWM: ["H5", "M4", "Ora 5", "P-Series", "P500", "Steed 5", "Steed 5E", "Tank 300", "Tank 500"],
  Haval: ["H1", "H2", "H6", "H6 GT", "H6C", "H7", "H9", "Jolion", "Jolion Max"],
  Hino: ["200", "300", "500"],
  Honda: [
    "Accord", "Amaze", "Ballade", "BR-V", "Brio", "Civic", "CR-V", "Elevate", "Fit", "FR-V", "HR-V", "Jazz",
    "Mobilio", "WR-V",
  ],
  Hummer: ["H3"],
  Hyundai: [
    "Accent", "Alcazar", "Atos", "Creta", "Elantra", "EX8", "Exter", "Getz", "Grand i10", "H-1", "H100 Bakkie", "i10",
    "i20", "i30", "ix35", "Kona", "Mighty", "Palisade", "Santa Fe", "Sonata", "Staria", "Tucson", "Veloster", "Venue",
  ],
  iCAUR: ["O3T", "V23", "V27"],
  Ineos: ["Grenadier"],
  Infiniti: ["Q50", "QX70"],
  Isuzu: ["D-Max", "FRR", "FTR", "KB", "Mu-x", "N Series", "NPR", "NQR"],
  Iveco: ["Daily"],
  JAC: ["N-Series", "T6", "T8", "T9", "X200"],
  Jaecoo: ["J5", "J7"],
  Jaguar: ["E-Pace", "F-Pace", "F-Type", "I-Pace", "XE", "XF", "XK"],
  Jeep: ["Cherokee", "Compass", "Gladiator", "Grand Cherokee", "Patriot", "Renegade", "Wrangler"],
  Jetour: ["Dashing", "T1", "T2", "X70"],
  JMC: ["Carrying", "Grand Avenue", "Landwind", "Vigus"],
  Kia: [
    "Carens", "Carnival", "Cerato", "K-Series Pick-Up", "Pegas", "Picanto", "Rio", "Sedona", "Seltos", "Sonet",
    "Sorento", "Soul", "Sportage", "Tasman",
  ],
  Lamborghini: ["Huracan", "Urus"],
  "Land Rover": [
    "Defender 110", "Defender 130", "Defender 90", "Discovery", "Discovery 3", "Discovery 4", "Discovery Sport",
    "Freelander", "Range Rover", "Range Rover Evoque", "Range Rover Sport", "Range Rover Velar", "Series 1",
  ],
  LDV: ["D90", "T60", "Terron"],
  Leapmotor: ["B10", "C10"],
  Lepas: ["L4", "L6"],
  Lexus: ["ES", "GX", "IS", "LX", "NX", "RX", "RZ", "UX"],
  Mahindra: [
    "Bolero", "KUV 100", "Pik Up", "Scorpio", "Scorpio N", "TUV 300", "XUV 300", "XUV 3XO", "XUV 500", "XUV 700",
    "Xylo",
  ],
  MAN: ["TGS"],
  Maserati: ["Ghibli", "Levante", "Quattroporte"],
  Mazda: ["2", "3", "323", "5", "B-Series", "BT-50", "CX-3", "CX-30", "CX-5", "CX-60", "MX-5"],
  "Mercedes-AMG": [
    "A-Class", "C-Class", "CLA", "CLS", "E-Class", "G-Class", "GLA", "GLB", "GLC", "GLE", "GT", "ML", "S-Class", "SL",
    "SLK", "SLS",
  ],
  "Mercedes-Benz": [
    "450 SL", "A-Class", "B-Class", "C-Class", "CLA", "CLC", "CLE", "CLK", "CLS", "E-Class", "EQE", "G-Class", "GL",
    "GLA", "GLB", "GLC", "GLE", "GLS", "ML", "R-Class", "S-Class", "SL", "SLC", "SLK", "Sprinter", "V-Class", "Viano",
    "Vito", "X-Class",
  ],
  MG: ["Cyberster", "HS", "MG3", "TF", "ZS"],
  MINI: ["Clubman", "Convertible", "Countryman", "Coupe", "Hatch", "Paceman"],
  Mitsubishi: [
    "ASX", "Colt", "Destinator", "Eclipse Cross", "Fuso", "Mirage", "Outlander", "Outlander Sport", "Pajero",
    "Pajero Sport", "Triton", "Xpander",
  ],
  Nissan: [
    "1-Tonner", "1400", "350Z", "370Z", "Almera", "GT-R", "Hardbody", "Juke", "Livina", "Magnite", "Micra", "Navara",
    "NP200", "NP300", "NV200", "NV350", "Pathfinder", "Patrol", "Qashqai", "Sentra", "Tekton", "Terra", "Tiida", "Ud",
    "X-Trail",
  ],
  Omoda: ["C5", "C7", "C9"],
  Opel: [
    "Adam", "Astra", "Combo", "Corsa", "Corsa Utility", "Crossland", "Crossland X", "Grandland X", "Meriva", "Mokka",
    "Mokka X", "Vivaro", "Zafira",
  ],
  Peugeot: ["107", "108", "2008", "207", "208", "3008", "308", "5008", "508", "Boxer", "Landtrek", "Partner", "RCZ"],
  Porsche: ["911", "Boxster", "Cayenne", "Cayman", "Macan", "Panamera"],
  Proton: ["Saga", "X50", "X70", "X90"],
  Renault: [
    "Captur", "Clio", "Duster", "Kadjar", "Kangoo", "Kiger", "Koleos", "Kwid", "Megane", "Sandero", "Scenic",
    "Trafic", "Triber",
  ],
  Smart: ["ForFour"],
  Subaru: ["Crosstrek", "Forester", "Impreza", "Outback", "WRX", "XV"],
  Suzuki: [
    "Across", "Alto", "Baleno", "Celerio", "Ciaz", "Dzire", "Eeco", "Ertiga", "Fronx", "Grand Vitara", "Ignis",
    "Jimny", "S-Presso", "Super Carry", "Swift", "SX4", "Vitara", "Vitara Brezza", "XL6",
  ],
  TATA: ["Bolt", "Curvv", "Harrier", "Indica", "LPT", "Osprey", "Punch", "Super Ace", "Tiago"],
  Toyota: [
    "86", "Agya", "Auris", "Avanza", "Avensis", "Aygo", "BZ4X", "C-HR", "Camry", "Coaster", "Condor", "Conquest",
    "Corolla", "Corolla Cross", "Corolla Quest", "Dyna", "Etios", "FJ Cruiser", "Fortuner", "GR 86", "GR Corolla",
    "GR Supra", "GR Yaris", "Hi-Ace", "Hilux", "Innova", "Land Cruiser 100", "Land Cruiser 200", "Land Cruiser 300",
    "Land Cruiser 70", "Land Cruiser 76", "Land Cruiser 78", "Land Cruiser 79", "Land Cruiser 80", "Land Cruiser FJ",
    "Land Cruiser Prado", "Quantum", "RAV4", "Rumion", "RunX", "Rush", "Stallion", "Starlet", "Starlet Cross", "Tazz",
    "Urban Cruiser", "Verso", "Vitz", "Yaris",
  ],
  "UD Trucks": ["Kuzer"],
  Volkswagen: [
    "Amarok", "Arteon", "Beetle", "Caddy", "Caddy Pick-Up", "California", "Caravelle", "CC", "Citi", "Crafter",
    "Golf", "Jetta", "Kombi", "Passat", "Polo", "Polo Vivo", "Scirocco", "T-Cross", "T-Roc", "Taigo", "Tayron",
    "Tiguan", "Tiguan Allspace", "Touareg", "Touran", "Transporter", "Up",
  ],
  Volvo: ["C30", "C40", "C70", "ES90", "EX30", "EX90", "S40", "S60", "S90", "V40", "V60", "XC40", "XC60", "XC90"],
};

const key = (s: string) => s.toLowerCase().replace(/[^a-z0-9]/g, "");
const find = (make?: string | null) => (make ? Object.keys(CARSCOZA_CATALOGUE).find((m) => key(m) === key(make)) ?? null : null);

/** The site's spelling of our make. Typed names ("vw", "Great Wall") are WeBuyCars' aliases. */
export const resolveCarsMake = (raw?: string | null) => find(raw?.replace(/^GAC MOTOR$/i, "GAC")) ?? find(resolveWbcMake(raw));
