import { UserRole } from '@prisma/client';
import { hashPassword } from '../src/auth.js';
import { prisma } from '../src/db.js';
import { describeHours, type WeeklyHours } from '../src/hours.js';
import { savePlatformAdmin } from './platform-admin.js';

/*
 * Adds the demo shop for testing. Safe to run again:
 * it never changes products, answers or passwords that already exist.
 */

const weekday = { open: '10:00', close: '20:00' };
const weeklyHours: WeeklyHours = {
  mon: weekday, tue: weekday, wed: weekday, thu: weekday, fri: weekday, sat: weekday, sun: { open: '11:00', close: '18:00' },
};

const products = [
  { name: 'Teakwood 3-Seater Sofa', aliases: 'sofa set, couch, సోఫా, सोफा', category: 'Living Room', priceInr: 42000, description: 'Solid teak frame with washable beige linen cushions.' },
  { name: 'Queen Size Storage Bed', aliases: 'cot, mancham, palang, మంచం, బెడ్, पलंग, बेड', category: 'Bedroom', priceInr: 34500, description: 'Engineered wood bed with hydraulic under-bed storage.' },
  { name: '6-Seater Dining Table Set', aliases: 'dining table, డైనింగ్ టేబుల్, डाइनिंग टेबल', category: 'Dining', priceInr: 48000, description: 'Sheesham wood dining table with 6 cushioned chairs.' },
  { name: 'Ergonomic Mesh Office Chair', aliases: 'chair, kurchi, kursi, కుర్చీ, कुर्सी', category: 'Office', priceInr: 8900, description: 'Breathable mesh back, lumbar support, and adjustable height.' },
  { name: 'Compact Study Desk', aliases: 'study table, డెస్క్, స్టడీ టేబుల్, स्टडी टेबल', category: 'Office', priceInr: 7500, description: '4-foot laminate desk with two side drawers.' },
  { name: '3-Door Sliding Wardrobe', aliases: 'almirah, beeruva, almari, బీరువా, अलमारी', category: 'Bedroom', priceInr: 39000, description: 'Walnut finish wardrobe with full-length mirror panel.' },
  { name: 'Coffee Table with Shelf', aliases: 'centre table, teapoy, టీపాయ్, टीपॉय', category: 'Living Room', priceInr: 6800, description: 'Rectangular wooden center table with lower magazine shelf.' },
  { name: 'TV Entertainment Unit', aliases: 'tv stand, TV cabinet, టీవీ స్టాండ్, टीवी स्टैंड', category: 'Living Room', priceInr: 14500, description: 'Fits up to 65-inch TVs with cable routing and closed cabinets.' },
  { name: '5-Tier Bookshelf', aliases: 'book rack, బుక్ షెల్ఫ్, किताबों की अलमारी', category: 'Storage', priceInr: 9200, description: 'Open wooden shelving unit suitable for books and decor.' },
  { name: 'Solid Wood Shoe Rack', aliases: 'shoe stand, chappal stand, షూ ర్యాక్, जूते का रैक', category: 'Storage', priceInr: 5400, description: 'Closed 3-flap cabinet holding up to 12 pairs of shoes.' },
];

const answers = [
  { question: 'What are your opening hours?', aliases: 'timings, open, close, షాప్ టైమింగ్స్, दुकान का समय', answer: 'We are open Monday to Saturday from 10:00 AM to 8:00 PM, and Sunday from 11:00 AM to 6:00 PM.' },
  { question: 'Do you offer home delivery?', aliases: 'shipping, home delivery, డెలివరీ, डिलीवरी', answer: 'Yes, we offer home delivery within the city. Delivery charges depend on distance and are confirmed by our staff.' },
  { question: 'Is installation included?', aliases: 'fitting, assembly, ఇన్‌స్టాలేషన్, फिटिंग', answer: 'Basic assembly and installation are included for beds, wardrobes, and dining tables.' },
  { question: 'What is your warranty policy?', aliases: 'guarantee, వారంటీ, वारंटी', answer: 'Solid wood frames carry a 3-year manufacturing warranty. Cushions and fabric are not covered.' },
  { question: 'Can I return or exchange furniture?', aliases: 'replace, refund, రిటర్న్, वापसी', answer: 'Unused items in original condition can be exchanged within 7 days of delivery after staff inspection.' },
];

async function addPerson(shopId: string, prefix: string, name: string, role: UserRole) {
  const email = process.env[`${prefix}_EMAIL`]?.trim().toLowerCase();
  const password = process.env[`${prefix}_PASSWORD`]?.trim();
  if (!email || !password) {
    console.log(`Skipped ${name}: set ${prefix}_EMAIL and ${prefix}_PASSWORD in server/.env to add this login.`);
    return;
  }
  if (await prisma.user.findUnique({ where: { email } })) return;
  await prisma.user.create({ data: { shopId, email, name, role, passwordHash: await hashPassword(password) } });
}

async function main() {
  await savePlatformAdmin();

  const shop = await prisma.shop.upsert({
    where: { slug: 'demo-shop' },
    update: {},
    create: {
      slug: 'demo-shop',
      name: 'Deccan Timber & Home (Demo)',
      phone: '+91 40 0000 1234',
      openingHours: describeHours(weeklyHours),
      weeklyHours,
      description: 'Made-up furniture shop for testing.',
    },
  });
  if (!shop.weeklyHours) {
    await prisma.shop.update({ where: { id: shop.id }, data: { weeklyHours, openingHours: describeHours(weeklyHours) } });
  }

  if ((await prisma.product.count({ where: { shopId: shop.id } })) === 0) {
    await prisma.product.createMany({ data: products.map((p) => ({ ...p, shopId: shop.id })) });
  }
  if ((await prisma.faq.count({ where: { shopId: shop.id } })) === 0) {
    await prisma.faq.createMany({ data: answers.map((a) => ({ ...a, shopId: shop.id })) });
  }
  // Older demo data had no Telugu and Hindi names. Fill only the empty ones.
  for (const p of products) {
    await prisma.product.updateMany({ where: { shopId: shop.id, name: p.name, aliases: '' }, data: { aliases: p.aliases } });
  }
  for (const a of answers) {
    await prisma.faq.updateMany({ where: { shopId: shop.id, question: a.question, aliases: '' }, data: { aliases: a.aliases } });
  }

  await addPerson(shop.id, 'SEED_ADMIN', 'Demo Admin', UserRole.ADMIN);
  await addPerson(shop.id, 'SEED_STAFF1', 'Ananya', UserRole.STAFF);
  await addPerson(shop.id, 'SEED_STAFF2', 'Ravi', UserRole.STAFF);
  console.log('Demo shop is ready.');
}

main()
  .catch((err) => {
    console.error('Could not add the demo data:', err);
    process.exitCode = 1;
  })
  .finally(() => prisma.$disconnect());
