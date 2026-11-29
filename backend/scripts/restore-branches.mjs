// Modawarah, 29 Nov 2026: Al Ardiya, Al Jahra and Sabah Al Ahmed were deleted and made again by hand in the
// dashboard. That removed their 79 delivery areas, locked their logins out and left their past orders with no
// branch. This puts all of it back (see branchRestore.mjs for exactly what it does and does not touch).
//
//   node scripts/restore-branches.mjs --tenant mdawra            dry run: prints the plan, writes nothing
//   node scripts/restore-branches.mjs --tenant mdawra --apply    writes it, all or nothing
import 'dotenv/config';
import { PrismaClient } from '@prisma/client';
import { BRANCHES, SHARED } from './branchPlan.mjs';
import { restoreBranches } from './branchRestore.mjs';

// The code that starts each branch's order numbers, and other spellings the branch may have been re-made under.
const CODES = {
  'Al Ardiya': { code: 'ARD' },
  'Al Aqeelah': { code: 'AQE', also: ['aqeela', 'eqaila', 'egaila'] },
  'Al Jahra': { code: 'JAH' },
  'Sabah Al Ahmed': { code: 'SAB', also: ['sabahalahmad'] },
};

// What the restaurant changed after the first setup, read back from the orders up to 29 Nov 2026:
// Sabah Al Ahmed also delivers to two areas that started under Al Aqeelah, and Sabah Al-Ahmad itself costs
// 0.500 KWD with block 2 at 0.250 KWD (client, 9 Nov).
const LATER = {
  'Sabah Al Ahmed': {
    areas: [
      ['Ali Sabah Al-Salem', 'علي صباح السالم'],
      ['Umm Al-Haiman', 'أم الهيمان'],
    ],
    fees: { 'Sabah Al-Ahmad': { deliveryFee: 0.5, blockFees: [{ block: '2', fee: 0.25 }] } },
  },
};

const args = process.argv.slice(2);
const apply = args.includes('--apply');
const slug = args[args.indexOf('--tenant') + 1];
if (!args.includes('--tenant') || !slug) {
  console.error('Usage: node scripts/restore-branches.mjs --tenant <slug> [--apply]');
  process.exit(1);
}

const plan = BRANCHES.map((b) => ({
  name: b.name,
  nameAr: b.nameAr,
  addressEn: b.addressEn,
  addressAr: b.addressAr,
  login: b.login,
  ...CODES[b.name],
  areas: [...b.areas, ...(LATER[b.name]?.areas || [])],
  fees: LATER[b.name]?.fees,
}));

// Say which database this is before anything else, without its password.
const target = new URL(process.env.DATABASE_URL);
console.log(`Database: ${target.host}  (${target.username.split('.')[1] || target.username})`);
console.log(apply ? 'APPLYING' : 'DRY RUN (add --apply to write)');

const prisma = new PrismaClient({ datasources: { db: { url: process.env.DATABASE_URL.replace(/connection_limit=\d+/, 'connection_limit=1') } } });
try {
  await restoreBranches(prisma, { slug, plan, shared: SHARED, apply });
  console.log(apply ? '\nDone. The website shows the areas again within 5 minutes.' : '\nNothing written (dry run).');
} catch (error) {
  console.error(`\nRestore failed, nothing was changed: ${String(error.message).split('\n').filter(Boolean).pop()}`);
  process.exitCode = 1;
} finally {
  await prisma.$disconnect();
}
