// Super Admin accounts: the people who sign in at /platform, create restaurants, and can open every
// restaurant's dashboard. Run from the backend folder. It works on the database in .env (the live one, on the
// PC that releases), so every command is a dry run until --apply is added.
//
//   node scripts/platform-admin.mjs --list                                       who is a Super Admin today
//   node scripts/platform-admin.mjs --email a@b.com --name "Full Name"           dry run: says what would happen
//   node scripts/platform-admin.mjs --email a@b.com --name "Full Name" --apply   makes the account
//   node scripts/platform-admin.mjs --email a@b.com --reset-password --apply     a new password, signs them out
//   node scripts/platform-admin.mjs --email a@b.com --disable --apply            switches the account off
//   node scripts/platform-admin.mjs --email a@b.com --enable --apply             and back on
//
// A new password is printed once, here and nowhere else. Give it to the person privately, never in a group chat.
import '../src/config.js';
import { prisma } from '../src/prisma.js';
import * as admins from '../src/services/platformAdmins.js';

const args = process.argv.slice(2);
const has = (flag) => args.includes(flag);
const valueOf = (flag) => {
  const at = args.indexOf(flag);
  const value = at >= 0 ? args[at + 1] : undefined;
  return value && !value.startsWith('--') ? value : undefined;
};

const databaseName = () => {
  try {
    const url = new URL(process.env.DATABASE_URL || '');
    return `${url.hostname}${url.username.includes('.') ? ` (project ${url.username.split('.').pop()})` : ''}`;
  } catch {
    return 'unknown';
  }
};

const printPassword = (account) => {
  console.log(`\n  Sign in at:  /platform/login on the website`);
  console.log(`  Email:       ${account.email}`);
  console.log(`  Password:    ${account.password}`);
  console.log('\n  This password is shown only now. Send it to the person privately.');
};

try {
  const apply = has('--apply');
  const email = valueOf('--email');
  console.log(`Database: ${databaseName()}\n`);

  if (has('--list') || !email) {
    const all = await admins.list();
    console.log(all.length ? 'Super Admins:' : 'No Super Admin yet.');
    for (const a of all) console.log(`  ${a.email.padEnd(34)} ${a.name.padEnd(22)} ${a.isActive ? 'active' : 'switched off'}  since ${a.createdAt.toISOString().slice(0, 10)}`);
    if (!email && !has('--list')) console.log('\nTo make one: --email <address> --name "<full name>" (add --apply to write).');
  } else if (has('--reset-password')) {
    if (!apply) console.log(`Would give ${email} a new password and sign them out everywhere. Nothing written (dry run).`);
    else {
      const account = await admins.resetPassword(email);
      console.log(`New password for ${account.name}. Their open sessions end within a minute.`);
      printPassword(account);
    }
  } else if (has('--disable') || has('--enable')) {
    const on = has('--enable');
    if (!apply) console.log(`Would switch ${email} ${on ? 'on' : 'off'}. Nothing written (dry run).`);
    else {
      const account = await admins.setActive(email, on);
      console.log(`${account.email} is now ${account.isActive ? 'active' : 'switched off (signed out within a minute)'}.`);
    }
  } else {
    const name = valueOf('--name');
    const existing = await admins.lookUp(email);
    if (existing?.kind === 'superAdmin') {
      console.log(`${existing.email} is already a Super Admin (${existing.name}). For a new password: --reset-password --apply`);
    } else if (existing) {
      console.log(`${existing.email} is already the ${existing.role} account of ${existing.restaurant || 'a restaurant'}.`);
      console.log('One email is one account: use another address, or remove that account under Users first.');
      process.exitCode = 1;
    } else if (!name) {
      console.log('Add --name "<full name>", so the account says whose it is.');
      process.exitCode = 1;
    } else if (!apply) {
      console.log(`Would make a Super Admin: ${name} <${email.trim().toLowerCase()}>`);
      console.log('They could create restaurants and open every restaurant\'s dashboard.');
      console.log('\nNothing written (dry run). Add --apply to make it.');
    } else {
      const account = await admins.create({ email, name });
      console.log(`Super Admin made: ${account.name}`);
      printPassword(account);
    }
  }
} catch (error) {
  console.error(`Failed: ${error.message}`);
  process.exitCode = 1;
} finally {
  await prisma.$disconnect();
}
