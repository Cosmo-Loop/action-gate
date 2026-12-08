// A stand-in for the `pg` module, preloaded with `node --require` by examples.test.ts. It records the connection a script asks
// for on stdout and refuses it, so a script under test never reaches a database whatever it would have done next.
'use strict';
const Module = require('node:module');
class Client {
  constructor(config) { process.stdout.write(`PG_STUB_CLIENT ${JSON.stringify(config ?? null)}\n`); }
  async connect() { throw new Error('pg-stub: no database in this test'); }
  async query() { throw new Error('pg-stub: no database in this test'); }
  async end() {}
}
const load = Module._load;
Module._load = function (request, parent, isMain) {
  return request === 'pg' ? { Client, Pool: Client } : load.call(this, request, parent, isMain);
};
