/** A dealership's address on separate lines (#834). The server also keeps the joined one-line `address`. */
export type AddressLines = { street: string; street2: string; suburb: string; city: string; postal_code: string };

export const ADDRESS_LINES: [keyof AddressLines, string, string][] = [
  ["street", "Street address", "e.g. 123 Main Road"],
  ["street2", "Address line 2 (optional)", "e.g. Unit 4, Bryanston Park"],
  ["suburb", "Suburb", "e.g. Bryanston"],
  ["city", "City", "e.g. Johannesburg"],
  ["postal_code", "Postal code", "e.g. 2191"],
];

export const PROVINCES = ["Eastern Cape", "Free State", "Gauteng", "KwaZulu-Natal", "Limpopo", "Mpumalanga", "Northern Cape",
  "North West", "Western Cape"] as const;

export const EMPTY_ADDRESS: AddressLines = { street: "", street2: "", suburb: "", city: "", postal_code: "" };

/** The stored lines, or an older one-line address on the street line so nothing is lost when it is edited. */
export const addressLinesOf = (d?: { address?: string | null; address_lines?: Partial<AddressLines> | null } | null): AddressLines =>
  d?.address_lines ? { ...EMPTY_ADDRESS, ...d.address_lines } : { ...EMPTY_ADDRESS, street: d?.address || "" };
