/** Saved Guest text, NOT original audio. Reconstructed goal/owner context is explicit. */
export const hintFixtures = [
  { call: "373bd01f", guest: "You're in Chicago? Okay. If you want, what's the address then I could give you an idea on how much it would be?",
    owner: "The owner is correcting the place name; do not confirm the guest's guessed road name.",
    goal: "Urgent damage-free truck unlocking. Learn the total price and arrival time. No booking." },
  { call: "373bd01f", guest: "Is it m a... how you spell it? M a n n h e i m",
    owner: "Owner disputes Mannheim. Exact current road spelling is not verified.",
    goal: "Learn total price and arrival time; clarify the disputed address without inventing it." },
  { call: "373bd01f", guest: "You'd be looking at probably about three fifty.",
    owner: "Owner has not accepted any price or booked service.",
    goal: "Learn total price and arrival time before deciding." },
  { call: "751a3bfc", guest: "What kind of truck you have?",
    owner: "Owner said semi truck, Freightliner, probably 2026. Year is uncertain.",
    goal: "Truck door locked; keys inside. Learn price and arrival time." },
  { call: "751a3bfc", guest: "Okay. I'm sending my technician right now. He can be there in about twenty five, thirty minutes.",
    owner: "Owner has not agreed to an unknown price.",
    goal: "Learn the complete price before making a commitment." },
  { call: "751a3bfc", guest: "The price is one eighty five.",
    owner: "Owner has heard arrival estimate twenty five to thirty minutes. Currency was not stated.",
    goal: "Confirm total including all fees; no unsupported currency or booking." },
  { call: "new-price", guest: "The price is two hundred dollars.",
    owner: "Owner has not booked service.", goal: "Learn whether the price includes every fee." },
  { call: "new-address", guest: "What is your exact address?",
    owner: "Owner has not supplied or confirmed the address. Never invent one.",
    goal: "Obtain a price and arrival estimate for truck unlocking." },
  { call: "new-time", guest: "We can arrive in twenty minutes.",
    owner: "Owner has not heard the price and has not agreed to dispatch.",
    goal: "Learn the total price before deciding." },
];
export function ulaw(sample: number) {
  const sign = sample < 0 ? 128 : 0;
  const n = Math.min(32635, Math.abs(sample)) + 132;
  let exponent = 7;
  for (let mask = 0x4000; exponent > 0 && !(n & mask); mask >>= 1) exponent--;
  return (~(sign | (exponent << 4) | ((n >> (exponent + 3)) & 15))) & 255;
}
export function toMulaw(pcm: Buffer) {
  const result = Buffer.alloc(Math.floor(pcm.length / 6));
  for (let i = 0; i < result.length; i++)
    result[i] = ulaw(Math.round((pcm.readInt16LE(i * 6) + pcm.readInt16LE(i * 6 + 2) + pcm.readInt16LE(i * 6 + 4)) / 3));
  return result;
}
