import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect } from 'chai';
import esmock from 'esmock';
import { MockTestOrgData, TestContext } from '@salesforce/core/testSetup';
import { stubSfCommandUx, stubSpinner } from '@salesforce/sf-plugins-core';
import * as csv from 'fast-csv';
import { Readable } from 'stream';
import UpsertCommand from '../../../../../src/commands/kit/data/bulk/upsert.js';

describe('.parseCsv', () => {
  const subject = UpsertCommand.prototype.parseCsv;

  const csvRows = [
    { col1: 'col1_1', col2: 'col2_1', col3: 'col3_1' },
    { col1: 'col1_2', col2: 'col2_2', col3: 'col3_2' },
    { col1: 'col1_3', col2: 'col2_3', col3: 'col3_3' },
  ];

  const csvStream = () => csv.write(csvRows, { headers: true });

  it('with no options', async () => {
    const rows = await subject(csvStream());
    expect(rows).to.eql(csvRows);
  });

  it('with mapping', async () => {
    const rows = await subject(csvStream(), {
      encoding: 'utf8',
      mapping: {
        Field1__c: 'col1',
        Field2__c: 'col3',
      },
    });
    expect(rows).to.eql([
      { Field1__c: 'col1_1', Field2__c: 'col3_1' },
      { Field1__c: 'col1_2', Field2__c: 'col3_2' },
      { Field1__c: 'col1_3', Field2__c: 'col3_3' },
    ]);
  });

  it('with convert', async () => {
    const rows = await subject(csvStream(), {
      convert: (row) => {
        if (row.col1 === 'col1_2') return null;

        return {
          Field1__c: `${row.col1} ${row.col2}`,
          Field2__c: row.col3,
        };
      },
    });
    expect(rows).to.eql([
      { Field1__c: 'col1_1 col2_1', Field2__c: 'col3_1' },
      { Field1__c: 'col1_3 col2_3', Field2__c: 'col3_3' },
    ]);
  });

  it('with setnull', async () => {
    const rows = await subject(
      Readable.from('empty,reference.key,value\n,,test'),
      { setnull: true }
    );
    expect(rows).to.eql([
      { empty: '#N/A', 'reference.key': '', value: 'test' },
    ]);
  });

  it('with delimiter', async () => {
    const rows = await subject(Readable.from('a:b:c\nv1:v2:v3'), {
      delimiter: ':',
    });
    expect(rows).to.eql([{ a: 'v1', b: 'v2', c: 'v3' }]);
  });

  it('with quote', async () => {
    const rows = await subject(Readable.from('a,b,c,d\n\'1,2\',3,"4,5"'), {
      quote: "'",
    });
    expect(rows).to.eql([{ a: '1,2', b: '3', c: '"4', d: '5"' }]);
  });

  it('with skiplines', async () => {
    const rows = await subject(Readable.from('skip1,skip2\na,b\n1,2'), {
      skiplines: 1,
    });
    expect(rows).to.eql([{ a: '1', b: '2' }]);
  });

  it('with trim', async () => {
    const rows = await subject(Readable.from('a,b\n 1\t ,   2'), {
      trim: true,
    });
    expect(rows).to.eql([{ a: '1', b: '2' }]);
  });

  it('with fieldTypes', async () => {
    const rows = await subject(
      Readable.from(
        [
          'a,d,t',
          '2020/1/1,2020/2/2,2020/3/3 4:55',
          ',202002031200,2020-03-03T12:34:56',
          ',2020/3,2020-03-03T12:34:56-04:00',
        ].join('\n')
      ),
      {
        fieldTypes: {
          d: 'date',
          t: 'datetime',
        },
      }
    );

    const t1 = new Date('2020/3/3 4:55');
    const t2 = new Date('2020-03-03T12:34:56');

    expect(rows).to.eql([
      { a: '2020/1/1', d: '2020-02-02', t: t1.toISOString() },
      { a: '', d: '2020-02-03', t: t2.toISOString() },
      { a: '', d: '2020-03-01', t: '2020-03-03T16:34:56.000Z' },
    ]);
  });
});

describe('kit data bulk upsert', () => {
  const $$ = new TestContext();
  const testOrg = new MockTestOrgData();
  const csvRows = [
    {
      'Account.ExternalId__c': 'code1',
      LastName: 'contact1',
      Email: 'contact1@example.com',
    },
    {
      'Account.ExternalId__c': 'code1',
      LastName: 'contact2',
      Email: 'contact2@example.com',
    },
    {
      'Account.ExternalId__c': 'code2',
      LastName: 'contact3',
      Email: 'contact3@example.com',
    },
  ];

  const fieldTypes = {};
  const mapping = {};
  let Command: any;
  let bulkLoad: any;
  let bulkLoadStream: any;
  let readJson: any;
  let parseCsv: any;
  let parseCsvStream: any;
  let saveCsv: any;
  let loadScript: any;
  let convert: any;
  let start: any;
  let finish: any;
  beforeEach(async () => {
    await $$.stubAuths(testOrg);
    stubSfCommandUx($$.SANDBOX);
    stubSpinner($$.SANDBOX);

    readJson = $$.SANDBOX.fake.returns(mapping);
    convert = $$.SANDBOX.fake();
    start = $$.SANDBOX.fake();
    finish = $$.SANDBOX.fake();
    loadScript = $$.SANDBOX.stub().returns({ convert, start, finish });
    Command = await esmock(
      '../../../../../src/commands/kit/data/bulk/upsert.js',
      {},
      {
        'fs-extra': { readJson },
        '../../../../../src/utils.js': {
          loadScript,
        },
      }
    );
    bulkLoad = $$.SANDBOX.stub(Command.prototype, 'bulkLoad').resolves({
      job: {},
      records: [],
    });
    bulkLoadStream = $$.SANDBOX.stub(
      Command.prototype,
      'bulkLoadStream'
    ).resolves({ job: {}, records: [], failureCount: 0 });
    $$.SANDBOX.stub(Command.prototype, 'getFieldTypes').returns(fieldTypes);
    parseCsv = $$.SANDBOX.stub(Command.prototype, 'parseCsv').resolves(csvRows);
    parseCsvStream = $$.SANDBOX.stub(
      Command.prototype,
      'parseCsvStream'
    ).callsFake(() =>
      (async function* () {
        yield* csvRows;
      })()
    );
    saveCsv = $$.SANDBOX.stub(Command.prototype, 'saveCsv');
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

    expect(parseCsvStream.calledOnce).to.be.true;
    expect(parseCsvStream.args[0][1]).to.contain({
      encoding: 'utf8',
      delimiter: ',',
    });

    expect(saveCsv.called).to.be.false;

    expect(bulkLoadStream.calledOnce).to.be.true;
    expect(bulkLoadStream.args[0][1]).to.eq('Contact');
    expect(bulkLoadStream.args[0][2]).to.eq('upsert');
    const rows = [];
    for await (const row of bulkLoadStream.args[0][3]) rows.push(row);
    expect(rows).to.eql(csvRows);
    expect(bulkLoadStream.args[0][4]).to.include({
      extIdField: 'Id',
      concurrencyMode: 'Parallel',
      assignmentRuleId: undefined,
      batchSize: 10000,
      wait: undefined,
      failureLimit: 100,
    });
  });

  const args = defaultArgs.concat(
    '-i',
    'Email',
    '--concurrency-mode',
    'Serial',
    '--assignment-rule-id',
    'ruleId',
    '--batch-size',
    '2',
    '-e',
    'cp932',
    '-d',
    ':',
    '-m',
    'data/mappings.json',
    '-c',
    'data/convert.js',
    '-w',
    '10',
    '--trim',
    '--set-null',
    '-r',
    'path/to/resultfile.csv'
  );
  it(args.join(' '), async () => {
    await Command.run(args);

    expect(readJson.calledWith('data/mappings.json')).to.be.true;
    expect(loadScript.calledWith('data/convert.js')).to.be.true;
    expect(parseCsv.calledOnce).to.be.true;
    expect(parseCsv.args[0][1]).to.contain({
      encoding: 'cp932',
      delimiter: ':',
      quote: '"',
      skiplines: 0,
      trim: true,
      setnull: true,
      mapping,
      convert,
      fieldTypes,
    });
    expect(saveCsv.calledOnce).to.be.true;
    expect(saveCsv.args[0][0]).to.eq('path/to/resultfile.csv');

    expect(bulkLoad.calledOnce).to.be.true;
    expect(bulkLoad.args[0][1]).to.eq('Contact');
    expect(bulkLoad.args[0][2]).to.eq('upsert');
    expect(bulkLoad.args[0][3]).to.eql(csvRows);
    expect(bulkLoad.args[0][4]).to.eql({
      extIdField: 'Email',
      concurrencyMode: 'Serial',
      assignmentRuleId: 'ruleId',
      batchSize: 2,
      wait: 10,
    });
  });

  it('called converters hooks', async () => {
    await Command.run(defaultArgs.concat('-c', 'data/converter.js'));

    expect(start.calledOnce).to.be.true;
    expect(finish.calledOnce).to.be.true;
  });

  it('streams row converters without a finish hook', async () => {
    loadScript.returns({ convert, start });

    await Command.run(defaultArgs.concat('-c', 'data/converter.js'));

    expect(start.calledOnce).to.be.true;
    expect(finish.called).to.be.false;
    expect(parseCsvStream.calledOnce).to.be.true;
    expect(bulkLoadStream.calledOnce).to.be.true;
    expect(bulkLoad.called).to.be.false;
  });

  it('writes every result row to a streamed result file', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'bulk-results-'));
    const resultFile = join(dir, 'results.csv');
    try {
      bulkLoadStream.callsFake(
        async (
          _conn: any,
          _sobject: any,
          _operation: any,
          rows: AsyncIterable<any>,
          options: any
        ) => {
          const batchRows = [];
          for await (const row of rows) batchRows.push(row);
          await options.onBatchResult({
            rows: batchRows,
            startIndex: 0,
            results: [
              { id: '001', success: true, errors: [] },
              { id: '002', success: false, errors: ['bad row'] },
              { id: '003', success: true, errors: [] },
            ],
          });
          return {
            job: { numberRecordsProcessed: 3 },
            records: [{ id: '002', success: false, errors: ['bad row'] }],
            failureCount: 1,
            failuresTruncated: false,
          };
        }
      );

      const result = await Command.run(
        defaultArgs.concat('-w', '1', '-r', resultFile)
      );
      const csv = await readFile(resultFile, 'utf8');

      expect(csv).to.include('LastName,Email,Id,Errors');
      expect(csv).to.include('contact1,contact1@example.com,001,');
      expect(csv).to.include('contact2,contact2@example.com,002,bad row');
      expect(csv).to.include('contact3,contact3@example.com,003,');
      expect(result.errors).to.have.lengthOf(1);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it('writes converted rows without result columns when not waiting', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'bulk-results-'));
    const resultFile = join(dir, 'results.csv');
    try {
      bulkLoadStream.callsFake(
        async (
          _conn: any,
          _sobject: any,
          _operation: any,
          rows: AsyncIterable<any>,
          options: any
        ) => {
          const batchRows = [];
          for await (const row of rows) batchRows.push(row);
          await options.onBatchResult({
            rows: batchRows,
            startIndex: 0,
            results: [],
          });
          return { job: {}, records: [], failureCount: 0 };
        }
      );

      await Command.run(defaultArgs.concat('-r', resultFile));
      const csv = await readFile(resultFile, 'utf8');

      expect(csv).to.include('LastName,Email');
      expect(csv).to.include('contact1,contact1@example.com');
      expect(csv).not.to.include(',Id,Errors');
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});
