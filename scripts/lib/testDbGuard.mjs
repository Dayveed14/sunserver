// Safety stop for every test script that writes data. Against this computer's own database anything goes; against a remote
// database (TiDB Cloud) the database name must contain "test", so a test can never be pointed at the live data by accident.
const host = process.env.DB_HOST ?? '127.0.0.1';
const local = ['127.0.0.1', 'localhost', '::1'].includes(host);
const name = process.env.DB_NAME ?? '';
if (!local && !/test/i.test(name)) {
  console.error(`Refusing to run: this script writes test data, and ${host}/${name || '(no name)'} is not a local database or one with "test" in its name.\n` +
    'On TiDB Cloud create a separate database (for example: CREATE DATABASE tv_test), set DB_NAME=tv_test, run `npm run db:init`, then run the tests.');
  process.exit(2);
}
if (!local) console.log(`Running against remote database ${host}/${name} (name contains "test", so this is allowed).`);
