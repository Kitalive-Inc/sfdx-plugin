import { Writable } from 'node:stream';
import { expect } from 'chai';
import { MockTestOrgData, TestContext } from '@salesforce/core/testSetup';
import { stubSpinner } from '@salesforce/sf-plugins-core';
import Command from '../../../../../src/commands/kit/data/bulk/query.js';

describe('kit data bulk query', () => {
  const $$ = new TestContext();
  const testOrg = new MockTestOrgData();
  const validQuery = 'SELECT Id, Name FROM Account';
  const duplicatedLabelsQuery =
    'SELECT Id, Name, Owner.Name, CreatedBy.Name FROM Account';
  const relationshipQuery = 'SELECT Id, Owner.Name, Owner.Email FROM Account';
  const emptyQuery = 'SELECT Id FROM Contact';
  const invalidQuery = 'invalid';

  let bulkQuery: any;
  let bulkQueryStream: any;
  let writeCsvStream: any;
  let streamedCsvRows: unknown[];
  let spinner: any;
  let logToStderr: any;
  beforeEach(async () => {
    await $$.stubAuths(testOrg);
    spinner = stubSpinner($$.SANDBOX);
    logToStderr = $$.SANDBOX.stub(Command.prototype, 'logToStderr');
    bulkQuery = $$.SANDBOX.stub(Command.prototype, 'bulkQuery').callsFake(
      (conn, query) => {
        switch (query) {
          case validQuery:
            return Promise.resolve([{ Id: 'id1', Name: 'name1' }]);
          case duplicatedLabelsQuery:
            return Promise.resolve([
              {
                Id: 'id1',
                Name: 'name1',
                'Owner.Name': 'owner1',
                'CreatedBy.Name': 'creator1',
              },
            ]);
          case relationshipQuery:
            return Promise.resolve([
              {
                Id: 'id1',
                'Owner.Name': 'user1',
                'Owner.Email': 'user1@example.com',
              },
            ]);
          case emptyQuery:
            return Promise.resolve([]);
          default:
            return Promise.reject(new Error('error message'));
        }
      }
    );
    bulkQueryStream = $$.SANDBOX.stub(
      Command.prototype,
      'bulkQueryStream'
    ).callsFake((conn, query) =>
      (async function* () {
        yield* await bulkQuery(conn, query);
      })()
    );
    streamedCsvRows = [];
    writeCsvStream = $$.SANDBOX.stub(
      Command.prototype,
      'writeCsvStream'
    ).callsFake(async (rows) => {
      for await (const row of rows) streamedCsvRows.push(row);
    });
  });

  it('success', async () => {
    const result = await Command.run(['-o', 'test@foo.bar', '-q', validQuery]);
    expect(bulkQueryStream.args[0][1]).to.eq(validQuery);
    expect(result).to.eql({ recordCount: 1 });
    expect(spinner.stop.calledBefore(writeCsvStream)).to.be.true;
    expect(spinner.stop.args[0][0]).to.eq('streaming results');
    expect(logToStderr.lastCall.args[0]).to.match(/^\n?1 records$/);
  });

  it('outputs object field labels', async () => {
    $$.SANDBOX.stub(Command.prototype, 'getFieldLabels').resolves(
      new Map([
        ['Id', 'Account ID'],
        ['Name', 'Account Name'],
      ])
    );

    await Command.run([
      '-o',
      'test@foo.bar',
      '-q',
      validQuery,
      '--object-field-label',
    ]);
    expect(streamedCsvRows).to.eql([
      { 'Account ID': 'id1', 'Account Name': 'name1' },
    ]);
  });

  it('outputs field label mappings', async () => {
    $$.SANDBOX.stub(Command.prototype, 'readFieldLabelMappings').returns({
      Id: 'Record ID',
    });

    await Command.run([
      '-o',
      'test@foo.bar',
      '-q',
      validQuery,
      '--field-label-mapping',
      'path/to/field-label-mapping.json',
    ]);
    expect(streamedCsvRows).to.eql([{ 'Record ID': 'id1', Name: 'name1' }]);
  });

  it('field label mappings override object field labels', async () => {
    $$.SANDBOX.stub(Command.prototype, 'getFieldLabels').resolves(
      new Map([
        ['Id', 'Account ID'],
        ['Name', 'Custom Name'],
      ])
    );

    await Command.run([
      '-o',
      'test@foo.bar',
      '-q',
      validQuery,
      '--object-field-label',
      '--field-label-mapping',
      'path/to/field-label-mapping.json',
    ]);
    expect(streamedCsvRows).to.eql([
      { 'Account ID': 'id1', 'Custom Name': 'name1' },
    ]);
  });

  it('outputs json with field labels', async () => {
    $$.SANDBOX.stub(Command.prototype, 'getFieldLabels').resolves(
      new Map([['Id', 'Account ID']])
    );

    const result = await Command.run([
      '-o',
      'test@foo.bar',
      '-q',
      validQuery,
      '--field-label-mapping',
      'path/to/field-label-mapping.json',
      '--json',
    ]);
    expect(result).to.eql([{ 'Account ID': 'id1', Name: 'name1' }]);
  });

  it('rejects duplicated output field labels', async () => {
    $$.SANDBOX.stub(Command.prototype, 'getFieldLabels').resolves(
      new Map([
        ['Id', 'Same Label'],
        ['Name', 'Same Label'],
        ['Owner.Name', 'User'],
        ['CreatedBy.Name', 'User'],
      ])
    );

    try {
      await Command.run([
        '-o',
        'test@foo.bar',
        '-q',
        duplicatedLabelsQuery,
        '--field-label-mapping',
        'path/to/field-label-mapping.json',
      ]);
      expect.fail('No error occurred');
    } catch (e) {
      expect((e as Error).message).to.contain(
        'Duplicated output field names: Same Label (Id, Name); User (Owner.Name, CreatedBy.Name)'
      );
      expect(bulkQuery.called).to.be.false;
      expect(spinner.start.called).to.be.false;
    }
  });

  it('query file', async () => {
    const getQuery = $$.SANDBOX.stub(Command.prototype, 'getQuery').returns(
      validQuery
    );

    await Command.run([
      '-o',
      'test@foo.bar',
      '--query-file',
      'path/to/query.soql',
    ]);
    expect(getQuery.args[0]).to.eql([undefined, 'path/to/query.soql']);
    expect(bulkQueryStream.args[0][1]).to.eq(validQuery);
    expect(logToStderr.lastCall.args[0]).to.match(/^\n?1 records$/);
  });

  it('empty', async () => {
    const result = await Command.run(['-o', 'test@foo.bar', '-q', emptyQuery]);
    expect(bulkQueryStream.args[0][1]).to.eq(emptyQuery);
    expect(result).to.eql({ recordCount: 0 });
    expect(streamedCsvRows).to.be.empty;
    expect(spinner.stop.args[0][0]).to.eq('no records');
  });

  it('reports a CSV write error', async () => {
    writeCsvStream.rejects(new Error('disk full'));

    try {
      await Command.run(['-o', 'test@foo.bar', '-q', validQuery]);
      expect.fail('No error occurred');
    } catch (e) {
      expect((e as Error).message).to.contain('disk full');
      expect(logToStderr.lastCall.args[0]).to.contain('disk full');
    }
  });

  it('error', async () => {
    try {
      await Command.run(['-o', 'test@foo.bar', '-q', invalidQuery]);
      expect.fail('No error occurred');
    } catch (e) {
      expect(bulkQueryStream.args[0][1]).to.eq(invalidQuery);
      expect(spinner.stop.args[0][0]).to.eq('error');
    }
  });

  it('options', async () => {
    await Command.run([
      '-o',
      'test@foo.bar',
      '-q',
      validQuery,
      '-w',
      '10',
      '--all',
    ]);
    expect(bulkQueryStream.args[0][2]).to.eql({ all: true, wait: 10 });
    expect(logToStderr.lastCall.args[0]).to.match(/^\n?1 records$/);
  });

  it('requires either query or query-file', async () => {
    try {
      await Command.run(['-o', 'test@foo.bar']);
      expect.fail('No error occurred');
    } catch (e) {
      expect((e as Error).message).to.contain(
        'Exactly one of the following must be provided: --query, --query-file'
      );
    }
  });

  it('rejects query and query-file together', async () => {
    try {
      await Command.run([
        '-o',
        'test@foo.bar',
        '-q',
        validQuery,
        '--query-file',
        'path/to/query.soql',
      ]);
      expect.fail('No error occurred');
    } catch (e) {
      expect((e as Error).message).to.contain(
        '--query cannot also be provided when using --query-file'
      );
      expect((e as Error).message).to.contain(
        '--query-file cannot also be provided when using --query'
      );
    }
  });
});

describe('kit data bulk query field labels', () => {
  const command = Object.create(Command.prototype) as Command;
  const objectInfo = {
    fields: [
      { name: 'Id', label: 'Account ID' },
      { name: 'Name', label: 'Account Name' },
      { name: 'OwnerId', label: 'Owner ID', relationshipName: 'Owner' },
    ],
  };

  it('resolves object field labels', async () => {
    const labels = await command.getFieldLabels(
      { describe: async () => objectInfo } as any,
      'SELECT Id, Name FROM Account',
      true
    );
    expect([...labels.entries()]).to.eql([
      ['Id', 'Account ID'],
      ['Name', 'Account Name'],
    ]);
  });

  it('resolves relationship name labels only for relationship Name fields', async () => {
    const labels = await command.getFieldLabels(
      { describe: async () => objectInfo } as any,
      'SELECT Id, Owner.Name, Owner.Email FROM Account',
      true
    );
    expect([...labels.entries()]).to.eql([
      ['Id', 'Account ID'],
      ['Owner.Name', 'Owner'],
    ]);
  });

  it('overrides object field labels with field label mappings', async () => {
    const commandWithMappings = Object.assign(
      Object.create(Command.prototype),
      {
        readFieldLabelMappings: () => ({ Name: 'Custom Name' }),
      }
    ) as Command;
    const labels = await commandWithMappings.getFieldLabels(
      { describe: async () => objectInfo } as any,
      'SELECT Id, Name FROM Account',
      true,
      'path/to/field-label-mapping.json'
    );
    expect([...labels.entries()]).to.eql([
      ['Id', 'Account ID'],
      ['Name', 'Custom Name'],
    ]);
  });
});

describe('kit data bulk query CSV stream', () => {
  const $$ = new TestContext();
  const command = Object.create(Command.prototype) as Command;

  it('writes the header and BOM once across streamed rows', async () => {
    const chunks: Buffer[] = [];
    const stream = new Writable({
      write(chunk: Buffer, _encoding, callback) {
        chunks.push(chunk);
        callback();
      },
    });
    async function* rows() {
      yield { Id: '001', Name: 'First' };
      yield { Id: '002', Name: 'Second' };
    }

    await command.writeCsvStream(rows(), stream);

    expect(Buffer.concat(chunks).toString('utf8')).to.eq(
      '\ufeffId,Name\n001,First\n002,Second'
    );
    expect(stream.writableFinished).to.be.true;
  });

  it('keeps stdout open without adding listeners across CSV writes', async () => {
    const chunks: Buffer[] = [];
    const stdout = new Writable({
      write(chunk: Buffer, _encoding, callback) {
        chunks.push(chunk);
        setImmediate(callback);
      },
    });
    const stdoutStub = $$.SANDBOX.stub(process, 'stdout').get(() => stdout);

    try {
      await command.writeCsvStream([{ Id: '001' }], process.stdout);
      await command.writeCsvStream([{ Id: '002' }], process.stdout);
    } finally {
      stdoutStub.restore();
    }

    expect(Buffer.concat(chunks).toString('utf8')).to.eq(
      '\ufeffId\n001\ufeffId\n002'
    );
    expect(stdout.writableEnded).to.be.false;
    expect(stdout.eventNames()).to.eql([]);
  });

  it('propagates a destination write error', async () => {
    const stream = new Writable({
      write(_chunk, _encoding, callback) {
        callback(new Error('disk full'));
      },
    });

    try {
      await command.writeCsvStream(
        (async function* () {
          yield { Id: '001' };
        })(),
        stream
      );
      expect.fail('No error occurred');
    } catch (e) {
      expect((e as Error).message).to.eq('disk full');
    }
  });
});
