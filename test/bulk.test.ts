import { EventEmitter } from 'node:events';
import { expect } from 'chai';
import esmock from 'esmock';
import { Connection } from '@salesforce/core';
import { bulkLoadStream } from '../src/bulk.js';

async function* recordStream(ids: string[]) {
  for (const Id of ids) yield { Id };
}

describe('bulkLoadStream', () => {
  it('submits streamed records in batches without retaining successful results', async () => {
    const batches: { records: { Id: string }[] }[] = [];
    const job = {
      createBatch: () => {
        const batch = new EventEmitter() as EventEmitter & {
          check: () => Promise<{ state: string; stateMessage: string }>;
          execute: (records: { Id: string }[]) => void;
          poll: () => void;
        };
        batch.check = async () => ({ state: 'Queued', stateMessage: '' });
        batch.execute = (records) => {
          batches.push({ records });
          queueMicrotask(() => batch.emit('queue'));
        };
        batch.poll = () => undefined;
        return batch;
      },
      close: async () => ({ id: '750000000000001' }),
    };
    const conn = {
      bulk: { createJob: () => job },
    } as unknown as Connection;

    const result = await bulkLoadStream(
      conn,
      'Account',
      'delete',
      recordStream(['001', '002', '003']),
      { batchSize: 2, wait: 0 }
    );

    expect(batches.map((batch) => batch.records)).to.eql([
      [{ Id: '001' }, { Id: '002' }],
      [{ Id: '003' }],
    ]);
    expect(result).to.eql({
      job: { id: '750000000000001' },
      records: [],
    });
  });

  it('does not create a job for an empty stream', async () => {
    let createJobCalled = false;
    const conn = {
      bulk: {
        createJob: () => {
          createJobCalled = true;
          throw new Error('A job must not be created');
        },
      },
    } as unknown as Connection;

    const result = await bulkLoadStream(
      conn,
      'Account',
      'delete',
      recordStream([])
    );

    expect(createJobCalled).to.be.false;
    expect(result).to.be.undefined;
  });

  it('keeps only failed results when waiting for completion', async () => {
    const job = {
      createBatch: () => {
        const batch = new EventEmitter() as EventEmitter & {
          check: () => Promise<{ state: string; stateMessage: string }>;
          execute: (records: { Id: string }[]) => void;
          poll: () => void;
        };
        batch.check = async () => ({ state: 'Queued', stateMessage: '' });
        batch.execute = () => queueMicrotask(() => batch.emit('queue'));
        batch.poll = () => {
          queueMicrotask(() =>
            batch.emit('response', [
              { id: '001', success: true, created: false, errors: [] },
              {
                id: '002',
                success: false,
                created: false,
                errors: ['delete failed'],
              },
            ])
          );
        };
        return batch;
      },
      close: async () => ({ id: '750000000000001' }),
    };
    const conn = {
      bulk: { createJob: () => job },
    } as unknown as Connection;

    const result = await bulkLoadStream(
      conn,
      'Account',
      'delete',
      recordStream(['001', '002']),
      { wait: 1 }
    );

    expect(result?.records).to.eql([
      {
        id: '002',
        success: false,
        created: false,
        errors: ['delete failed'],
      },
    ]);
  });

  it('limits retained failures and publishes batches in input order', async () => {
    let batchNumber = 0;
    const published: Array<{ startIndex: number; id: string }> = [];
    const job = {
      createBatch: () => {
        const index = batchNumber++;
        const batch = new EventEmitter() as EventEmitter & {
          check: () => Promise<{ state: string; stateMessage: string }>;
          execute: () => void;
          poll: () => void;
        };
        batch.check = async () => ({ state: 'Queued', stateMessage: '' });
        batch.execute = () => queueMicrotask(() => batch.emit('queue'));
        batch.poll = () => {
          setTimeout(
            () =>
              batch.emit('response', [
                {
                  id: String(index),
                  success: false,
                  created: false,
                  errors: ['failed'],
                },
              ]),
            index === 0 ? 20 : 0
          );
        };
        return batch;
      },
      close: async () => ({ id: '750000000000001' }),
    };
    const conn = {
      bulk: { createJob: () => job },
    } as unknown as Connection;

    const result = await bulkLoadStream(
      conn,
      'Account',
      'update',
      recordStream(['001', '002']),
      {
        batchSize: 1,
        wait: 1,
        failureLimit: 1,
        onBatchResult: async ({ rows, results, startIndex }) => {
          published.push({ startIndex, id: results[0].id ?? '' });
          expect(rows).to.eql([
            { Id: String(startIndex + 1).padStart(3, '0') },
          ]);
        },
      }
    );

    expect(published).to.eql([
      { startIndex: 0, id: '0' },
      { startIndex: 1, id: '1' },
    ]);
    expect(result?.failureCount).to.eq(2);
    expect(result?.failuresTruncated).to.be.true;
    expect(result?.records).to.have.lengthOf(1);
  });
});

describe('bulk query results', () => {
  const conn = { bulk2: { pollInterval: 1000 } } as unknown as Connection;
  let job: {
    id: string;
    locator?: string;
    open: () => Promise<void>;
    poll: () => Promise<void>;
    delete: () => Promise<void>;
    createQueryRequest: (request: {
      path: string;
    }) => Promise<{ Id: string }[]>;
  };
  let bulk: typeof import('../src/bulk.js');

  beforeEach(async () => {
    job = {
      id: '750000000000001',
      locator: undefined,
      open: async () => undefined,
      poll: async () => undefined,
      delete: async () => undefined,
      createQueryRequest: async () => [],
    };
    bulk = await esmock('../src/bulk.js', {
      '@jsforce/jsforce-node/lib/api/bulk2.js': {
        QueryJobV2: function () {
          return job;
        },
      },
    });
  });

  it('collects a large result page without exceeding the call stack', async () => {
    const page = Array.from({ length: 150_000 }, (_, index) => ({
      Id: String(index),
    }));
    job.locator = 'null';
    job.createQueryRequest = async () => page;

    const records = await bulk.bulkQuery(conn, 'SELECT Id FROM Account');

    expect(records).to.have.lengthOf(page.length);
    expect(records[0]).to.equal(page[0]);
    expect(records.at(-1)).to.equal(page.at(-1));
  });

  it('parses each Bulk API result page independently', async () => {
    const requests: string[] = [];
    job.createQueryRequest = async ({ path }) => {
      requests.push(path);
      job.locator = requests.length === 1 ? 'next page' : 'null';
      return [{ Id: String(requests.length).padStart(3, '0') }];
    };

    const records = await bulk.bulkQuery(conn, 'SELECT Id FROM Account');

    expect(records).to.eql([{ Id: '001' }, { Id: '002' }]);
    expect(requests).to.eql([
      '/750000000000001/results',
      '/750000000000001/results?locator=next%20page',
    ]);
  });

  it('fetches bounded pages only as the consumer advances', async () => {
    const requests: string[] = [];
    job.createQueryRequest = async ({ path }) => {
      requests.push(path);
      job.locator = requests.length === 1 ? 'next page' : 'null';
      return [{ Id: String(requests.length) }];
    };
    const records = bulk.bulkQueryStream(conn, 'SELECT Id FROM Account');

    expect(requests).to.be.empty;
    expect((await records.next()).value).to.eql({ Id: '1' });
    expect(requests).to.eql(['/750000000000001/results?maxRecords=2000']);
    expect((await records.next()).value).to.eql({ Id: '2' });
    expect(requests).to.eql([
      '/750000000000001/results?maxRecords=2000',
      '/750000000000001/results?locator=next%20page&maxRecords=2000',
    ]);
    expect((await records.next()).done).to.be.true;
  });
});
