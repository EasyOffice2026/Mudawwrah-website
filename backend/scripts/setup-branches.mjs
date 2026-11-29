// Applies the restaurant's branch setup: opening hours (with the Friday prayer
// break) and the delivery areas each branch serves. Safe to run again: hours are
// overwritten, areas are added or updated by name, nothing is deleted.
//
//   node scripts/setup-branches.mjs --tenant mdawra            dry run: prints the plan, writes nothing
//   node scripts/setup-branches.mjs --tenant mdawra --apply    writes it
//
// Fee and minimum stay empty on every area, so the Settings values apply
// (1.000 KWD / 2.000 KWD, the same everywhere per the client).
import { randomBytes } from 'node:crypto';
import bcrypt from 'bcryptjs';
import { PrismaClient } from '@prisma/client';

import { FRIDAY_PRAYER, BRANCHES, SHARED, loose } from './branchPlan.mjs';

const args = process.argv.slice(2);
const apply = args.includes('--apply');
const slug = args[args.indexOf('--tenant') + 1];
if (!args.includes('--tenant') || !slug) {
  console.error('Usage: node scripts/setup-branches.mjs --tenant <slug> [--apply]');
  process.exit(1);
}

const prisma = new PrismaClient();

try {
  const tenant = await prisma.tenant.findUnique({ where: { slug } });
  if (!tenant) throw new Error(`No restaurant with slug "${slug}"`);
  const existing = await prisma.pickupLocation.findMany({ where: { tenantId: tenant.id } });
  console.log(`${apply ? 'APPLYING' : 'DRY RUN (add --apply to write)'} for ${tenant.nameEn} (${slug})\n`);

  for (const plan of BRANCHES) {
    const branch = existing.find((b) => loose(b.nameEn) === loose(plan.name));
    if (!branch) {
      console.log(`! Branch "${plan.name}" not found — skipped. Branches here: ${existing.map((b) => b.nameEn).join(', ')}`);
      continue;
    }
    const sample = plan.hours[0].open === plan.hours[0].close ? '24 hours' : `${plan.hours[0].open}–${plan.hours[0].close}`;
    console.log(`${branch.nameEn}: hours ${sample}, Friday break ${FRIDAY_PRAYER.from}–${FRIDAY_PRAYER.to}`);
    const blank = (text) => !text || /^[?\s]+$/.test(text);
    const details = { hours: plan.hours };
    if (plan.allowedIps) {
      details.allowedIps = plan.allowedIps;
      console.log(`  ips    ${plan.allowedIps.join(', ')}`);
    }
    for (const key of ['nameAr', 'addressEn', 'addressAr']) {
      if (blank(branch[key]) && plan[key]) {
        details[key] = plan[key];
        console.log(`  set    ${key}: ${plan[key]}`);
      }
    }
    if (apply) await prisma.pickupLocation.update({ where: { id: branch.id }, data: details });

    if (plan.login) {
      // Emails are unique across every restaurant, so this lookup is not tenant-scoped.
      const user = await prisma.user.findUnique({ where: { email: plan.login } });
      if (user) {
        console.log(`  login  ${plan.login} already exists — left as it is`);
      } else if (apply) {
        const password = randomBytes(9).toString('base64url');
        await prisma.user.create({
          data: { tenantId: tenant.id, email: plan.login, password: await bcrypt.hash(password, 10), name: `${branch.nameEn} branch`, role: 'BRANCH', branchId: branch.id },
        });
        console.log(`  login  ${plan.login}  password: ${password}  (shown once — pass it to the branch)`);
      } else {
        console.log(`  login  ${plan.login} will be created`);
      }
    }

    const zones = await prisma.deliveryZone.findMany({ where: { tenantId: tenant.id, branchId: branch.id } });
    for (const [nameEn, nameAr] of plan.areas) {
      const zone = zones.find((z) => loose(z.nameEn) === loose(nameEn));
      const shared = SHARED[nameEn];
      const displayOrder = shared && loose(shared[0]) !== loose(plan.name) ? 1 : 0;
      const note = !shared ? '' : displayOrder ? `  (covers when ${shared[0]} is closed)` : '  (first choice)';
      console.log(`  ${zone ? 'update' : 'add   '} ${nameEn} / ${nameAr}${note}`);
      if (!apply) continue;
      const data = { nameEn, nameAr, isActive: true, displayOrder };
      if (zone) await prisma.deliveryZone.update({ where: { id: zone.id }, data });
      else await prisma.deliveryZone.create({ data: { tenantId: tenant.id, branchId: branch.id, ...data } });
    }
    const extra = zones.filter((z) => !plan.areas.some(([nameEn]) => loose(nameEn) === loose(z.nameEn)));
    for (const z of extra) console.log(`  keep   ${z.nameEn} (already there, not in this list)`);
    if (!plan.areas.length) console.log('  (no delivery areas yet)');
  }

  // An area under two branches is fine when planned (SHARED); anything else is worth a look.
  const all = await prisma.deliveryZone.findMany({ where: { tenantId: tenant.id }, include: { branch: { select: { nameEn: true } } } });
  const seen = new Map();
  for (const z of all) {
    const key = loose(z.nameEn);
    const planned = Object.keys(SHARED).some((name) => loose(name) === key);
    if (seen.has(key) && seen.get(key) !== z.branch.nameEn && !planned) console.log(`! "${z.nameEn}" is served by both ${seen.get(key)} and ${z.branch.nameEn}`);
    seen.set(key, z.branch.nameEn);
  }
  console.log(apply ? '\nDone.' : '\nNothing written (dry run).');
} catch (error) {
  console.error(`Setup failed: ${error.message}`);
  process.exitCode = 1;
} finally {
  await prisma.$disconnect();
}
