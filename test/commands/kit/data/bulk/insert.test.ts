import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect } from 'chai';
import esmock from 'esmock';
import { MockTestOrgData, TestContext } from '@salesforce/core/testSetup';
import { stubSfCommandUx, stubSpinner } from '@salesforce/sf-plugins-core';

describe('kit data bulk insert', () => {
  const $$ = new TestContext();
  const testOrg = new MockTestOrgData();

  const csvRows = [
    { LastName: 'contact1', Email: 'contact1@example.com' },
    { LastName: 'contact2', Email: 'contact2@example.com' },
    { LastName: 'contact3', Email: 'contact3@example.com' },
  ];

  let Command: any;
  let bulkLoadStream: any;
  let parseCsvStream: any;
  beforeEach(async () => {
    await $$.stubAuths(testOrg);
    stubSfCommandUx($$.SANDBOX);
    stubSpinner($$.SANDBOX);

    Command = await esmock(
      '../../../../../src/commands/kit/data/bulk/insert.js'
    );
    bulkLoadStream = $$.SANDBOX.stub(
      Command.prototype,
      'bulkLoadStream'
    ).resolves({
      job: {} as any,
      records: [],
    });
    $$.SANDBOX.stub(Command.prototype, 'getFieldTypes').resolves({});
    parseCsvStream = $$.SANDBOX.stub(
      Command.prototype,
      'parseCsvStream'
    ).callsFake(() =>
      (async function* () {
        yield* csvRows;
      })()
    );
    $$.SANDBOX.stub(Command.prototype, 'saveCsv');
  });

  const defaultArgs = [
    '-o',
    'test@foo.bar',
    '-s',
    'Contact',
    '-f',
    'data/Contact.csv',
  ];
  it(defaultArgs.join(' '), async () => {
    await Command.run(defaultArgs);
    expect(parseCsvStream.calledWith('data/Contact.csv')).to.be.true;

    expect(bulkLoadStream.calledOnce).to.be.true;
    expect(bulkLoadStream.args[0][1]).to.eq('Contact');
    expect(bulkLoadStream.args[0][2]).to.eq('insert');
    const rows = [];
    for await (const row of bulkLoadStream.args[0][3]) rows.push(row);
    expect(rows).to.eql(csvRows);
    expect(bulkLoadStream.args[0][4]).to.include({
      extIdField: undefined,
      concurrencyMode: 'Parallel',
      assignmentRuleId: undefined,
      batchSize: 10000,
      wait: undefined,
      failureLimit: 100,
    });
  });

  it('streams convert-only output without submitting a job', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'bulk-convert-'));
    try {
      await Command.run([
        '-o',
        'test@foo.bar',
        '-s',
        'Contact',
        '-f',
        join(dir, 'contacts.csv'),
        '--convert-only',
      ]);

      const csv = await readFile(join(dir, 'contacts.converted.csv'), 'utf8');
      expect(csv).to.include('LastName,Email');
      expect(csv).to.include('contact1,contact1@example.com');
      expect(bulkLoadStream.called).to.be.false;
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});
