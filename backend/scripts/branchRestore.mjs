// Puts back what a restaurant loses when its branches are deleted and made again by hand.
//
// Deleting a branch also deletes its delivery areas, leaves its login with no branch (locked out), and leaves its
// past orders with no branch and no area. This finds the re-made branches, gives them their names and order codes
// back, re-links the logins, adds the areas again and re-links the past orders by their order number (ARD…, SAB…).
//
// It never deletes anything, never touches opening hours, prep time or the address lock, and leaves a branch that
// still has delivery areas exactly as it is. Running it twice changes nothing the second time.
import { loose } from './branchPlan.mjs';

/**
 * @param prisma  a PrismaClient
 * @param slug    the restaurant
 * @param plan    [{ name, code, also?, nameAr?, addressEn?, addressAr?, login?, areas: [[nameEn, nameAr]],
 *                  fees?: { [areaNameEn]: { deliveryFee?, blockFees? } } }]
 * @param shared  { [areaNameEn]: [first-choice branch, cover branch] } for an area listed under two branches
 * @param apply   false prints the plan and writes nothing
 */
export const restoreBranches = async (prisma, { slug, plan, shared = {}, apply = false, log = console.log }) => {
  const tenant = await prisma.tenant.findUnique({ where: { slug } });
  if (!tenant) throw new Error(`No restaurant with slug "${slug}"`);
  const existing = await prisma.pickupLocation.findMany({ where: { tenantId: tenant.id } });

  // Which row is which branch. Anything unclear stops the run before a single write.
  const matched = plan.map((p) => ({
    p,
    hits: existing.filter((b) => b.orderCode === p.code || [loose(p.name), ...(p.also || [])].some((key) => loose(b.nameEn).startsWith(key))),
  }));
  const problems = [];
  for (const { p, hits } of matched) {
    if (!hits.length) problems.push(`no branch found for "${p.name}" (branches here: ${existing.map((b) => b.nameEn).join(', ') || 'none'})`);
    if (hits.length > 1) problems.push(`more than one branch looks like "${p.name}": ${hits.map((b) => b.nameEn).join(', ')}`);
  }
  const used = matched.flatMap(({ hits }) => hits.map((b) => b.id));
  if (new Set(used).size !== used.length) problems.push('one branch matches two entries of the plan');
  if (problems.length) throw new Error(`Nothing was changed: ${problems.join('; ')}`);

  const summary = { restaurant: tenant.slug, applied: apply, branches: {} };

  const run = async (db) => {
    for (const { p, hits } of matched) {
      const branch = hits[0];
      const done = { renamed: [], login: 'none', areasAdded: 0, areasKept: 0, orders: 0, pickups: 0, orderAreas: 0, notInPlan: [] };
      summary.branches[p.name] = done;
      log(`\n${p.name}  (now "${branch.nameEn}", made ${branch.createdAt.toISOString().slice(0, 16).replace('T', ' ')} UTC)`);

      // 1. Name, Arabic name, address and order code.
      const want = { nameEn: p.name, nameAr: p.nameAr, addressEn: p.addressEn, addressAr: p.addressAr, orderCode: p.code };
      const changes = Object.fromEntries(Object.entries(want).filter(([key, value]) => value !== undefined && branch[key] !== value));
      for (const [key, value] of Object.entries(changes)) log(`  set    ${key}: ${JSON.stringify(branch[key])} -> ${JSON.stringify(value)}`);
      done.renamed = Object.keys(changes);
      if (apply && done.renamed.length) await db.pickupLocation.update({ where: { id: branch.id }, data: changes });

      // 2. The branch's login: a deleted branch leaves it with no branch, which locks it out.
      if (p.login) {
        const user = await db.user.findUnique({ where: { email: p.login } });
        if (!user || user.tenantId !== tenant.id || user.role !== 'BRANCH') {
          done.login = 'missing';
          log(`  login  ${p.login} not found in this restaurant — skipped`);
        } else if (user.branchId === branch.id) {
          done.login = 'ok';
          log(`  login  ${p.login} already on this branch`);
        } else if (user.branchId) {
          done.login = 'elsewhere';
          log(`  login  ${p.login} is on another branch — left as it is`);
        } else {
          done.login = 'linked';
          log(`  login  ${p.login} -> linked to this branch again`);
          if (apply) await db.user.update({ where: { id: user.id }, data: { branchId: branch.id } });
        }
      }

      // 3. Delivery areas, only for a branch that has none: a branch with areas was not deleted.
      const zones = await db.deliveryZone.findMany({ where: { tenantId: tenant.id, branchId: branch.id } });
      if (zones.length) {
        done.areasKept = zones.length;
        log(`  areas  ${zones.length} already there — left as they are`);
      } else {
        const rows = p.areas.map(([nameEn, nameAr]) => {
          const pair = shared[nameEn];
          const fee = p.fees?.[nameEn] || {};
          return {
            tenantId: tenant.id,
            branchId: branch.id,
            nameEn,
            nameAr,
            isActive: true,
            displayOrder: pair && loose(pair[0]) !== loose(p.name) ? 1 : 0,
            ...(fee.deliveryFee !== undefined ? { deliveryFee: fee.deliveryFee } : {}),
            ...(fee.blockFees ? { blockFees: fee.blockFees } : {}),
          };
        });
        done.areasAdded = rows.length;
        log(`  areas  ${rows.length} to add: ${rows.map((r) => r.nameEn).join(', ')}`);
        for (const r of rows.filter((x) => x.deliveryFee !== undefined || x.blockFees)) {
          log(`         ${r.nameEn}: fee ${r.deliveryFee ?? 'as in Settings'}${r.blockFees ? `, ${r.blockFees.map((b) => `block ${b.block} = ${b.fee}`).join(', ')}` : ''}`);
        }
        if (apply && rows.length) await db.deliveryZone.createMany({ data: rows });
      }

      // 4. Past orders. The order number starts with the branch's code, so it still says whose order it was.
      //    Plain SQL on purpose: these rows are history, and their "last changed" time must stay what it was.
      const like = `^${p.code}[0-9]`;
      const [counts] = await db.$queryRaw`
        select count(*) filter (where "branchId" is null)::int as orders,
               count(*) filter (where "pickupLocationId" is null and "orderType" = 'PICKUP')::int as pickups,
               count(*) filter (where "zoneId" is null and "orderType" = 'DELIVERY')::int as areas
          from "Order" where "tenantId" = ${tenant.id} and "orderNumber" ~ ${like}`;
      if (apply) {
        done.orders = await db.$executeRaw`update "Order" set "branchId" = ${branch.id}
          where "tenantId" = ${tenant.id} and "branchId" is null and "orderNumber" ~ ${like}`;
        done.pickups = await db.$executeRaw`update "Order" set "pickupLocationId" = ${branch.id}
          where "tenantId" = ${tenant.id} and "pickupLocationId" is null and "orderType" = 'PICKUP' and "orderNumber" ~ ${like}`;
        done.orderAreas = await db.$executeRaw`update "Order" o set "zoneId" = z.id from "DeliveryZone" z
          where o."tenantId" = ${tenant.id} and o."zoneId" is null and o."orderType" = 'DELIVERY' and o."orderNumber" ~ ${like}
            and z."tenantId" = ${tenant.id} and z."branchId" = ${branch.id}
            and (lower(o.area) = lower(z."nameEn") or o.area = z."nameAr")`;
        log(`  orders ${done.orders} given their branch back, ${done.pickups} pickup orders their pickup branch, ${done.orderAreas} their delivery area`);
      } else {
        Object.assign(done, { orders: counts.orders, pickups: counts.pickups });
        log(`  orders ${counts.orders} to give their branch back, ${counts.pickups} pickup orders, up to ${counts.areas} delivery areas on orders`);
      }

      // A check for the reader: areas this branch delivered to lately that the plan does not list.
      const seen = await db.$queryRaw`select distinct area from "Order"
        where "tenantId" = ${tenant.id} and "orderType" = 'DELIVERY' and "orderNumber" ~ ${like}
          and "createdAt" > now() - interval '30 days' and area is not null and area <> ''`;
      const listed = zones.length ? zones.map((z) => [z.nameEn, z.nameAr]) : p.areas;
      done.notInPlan = seen.map((row) => row.area).filter((area) => !listed.some(([en, ar]) => loose(en) === loose(area) || ar === area));
      if (done.notInPlan.length) log(`  ! delivered to in the last 30 days but not in this list: ${done.notInPlan.join(', ')}`);
    }
  };

  if (apply) await prisma.$transaction(run, { timeout: 120_000, maxWait: 20_000 });
  else await run(prisma);
  return summary;
};
