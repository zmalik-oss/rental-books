// Edit these for your own portfolio. People, owners, properties and accounts live in the database
// (see db/setup.example.sql), not here.
export const TIMEZONE = "America/New_York";

// Used only as context for the assistant, e.g. "Ohio" or "Ontario".
export const LOCATION = "";

// Late fee as a share of the rent or the balance owed, whichever is less. Check your local legal limit.
export const LATE_FEE_RATE = 0.1;

// Shown when a tenant moves out with a deposit on file. Check your local deadline.
export const DEPOSIT_RETURN_NOTE = "check your local deadline for returning or itemizing it";

// Defaults the assistant follows unless an admin or editor says otherwise.
// Billing the full first month and deposit = one month's rent are also the defaults in src/actions.js.
export const HOUSE_RULES = [
  "No proration: a tenant who moves in after the 1st still pays the whole first month. Only use first_month_rent when the message or lease says the first month is prorated or gives a different amount.",
  "Security deposit is one month's rent unless the lease or message gives another amount. Never ask for the deposit amount.",
];
