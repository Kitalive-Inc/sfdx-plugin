/* eslint-disable */
import path from 'path';
import fs from 'node:fs';
import { once } from 'node:events';
import { pipeline } from 'node:stream/promises';
import { format } from '@fast-csv/format';
import { Connection, Messages } from '@salesforce/core';
import { Duration } from '@salesforce/kit';
import { Flags } from '@salesforce/sf-plugins-core';
import { JsonMap } from '@salesforce/ts-types';
import { Record } from '@jsforce/jsforce-node';
import {
  BatchInfo,
  BulkIngestBatchResult,
  BulkOptions as JobOptions,
  JobInfo,
} from '@jsforce/jsforce-node/lib/api/bulk.js';
import {
  IngestOperation,
  QueryJobV2,
} from '@jsforce/jsforce-node/lib/api/bulk2.js';
import CsvConvertCommand, {
  CsvCommand,
  convertCsv,
  prepareCsvConversion,
  CsvConvertOptions,
} from './commands/kit/data/csv/convert.js';
import * as utils from './utils.js';

Messages.importMessagesDirectoryFromMetaUrl(import.meta.url);
export const messages = Messages.loadMessages(
  '@kitalive/sfdx-plugin',
  'data.bulk'
);

export type BulkOptions = JobOptions & {
  batchSize?: number;
  wait?: number;
  failureLimit?: number;
  onBatchResult?: (batch: {
    rows: Record[];
    results: BulkIngestBatchResult;
    startIndex: number;
  }) => Promise<void>;
};

export type BatchError = {
  line: number;
  message: string;
  data: Record;
};

export type BulkResult =
  | {
      job?: JobInfo;
      batches?: BatchInfo[];
      records: BulkIngestBatchResult;
      errors?: BatchError[];
      failureCount?: number;
      failuresTruncated?: boolean;
    }
  | undefined;

export type QueryOptions = {
  all?: boolean;
  wait?: number;
};

const BULK_QUERY_PAGE_SIZE = 2000;

type BulkQueryResultJob = {
  id: string;
  locator?: string;
  createQueryRequest: (request: {
    method: 'GET';
    path: string;
    headers: { Accept: 'text/csv' };
  }) => Promise<Record[]>;
};

async function* bulkQueryPages(
  job: BulkQueryResultJob,
  maxRecords?: number
): AsyncGenerator<Record[]> {
  let locator: string | undefined;

  do {
    const params = [
      locator ? `locator=${encodeURIComponent(locator)}` : '',
      maxRecords ? `maxRecords=${maxRecords}` : '',
    ]
      .filter(Boolean)
      .join('&');
    const path = `/${job.id}/results${params ? `?${params}` : ''}`;
    const page = await job.createQueryRequest({
      method: 'GET',
      path,
      headers: { Accept: 'text/csv' },
    });
    locator = job.locator;
    yield page;
  } while (locator && locator !== 'null');
}

async function* bulkQueryPageRecords(
  job: BulkQueryResultJob,
  maxRecords?: number
): AsyncGenerator<Record> {
  for await (const page of bulkQueryPages(job, maxRecords)) yield* page;
}

async function collectRecords(rows: AsyncIterable<Record>): Promise<Record[]> {
  const records: Record[] = [];
  for await (const record of rows) records.push(record);
  return records;
}

async function* bulkQueryRecords(
  conn: Connection,
  query: string,
  options?: QueryOptions,
  maxRecords?: number
): AsyncGenerator<Record> {
  const wait = options?.wait ?? 5;
  const job = new QueryJobV2(conn, {
    bodyParams: {
      query,
      operation: options?.all ? 'queryAll' : 'query',
    },
    pollingOptions: {
      pollInterval: conn.bulk2.pollInterval,
      pollTimeout: Duration.minutes(wait).milliseconds,
    },
  } as never);

  try {
    await job.open();
    await job.poll(
      conn.bulk2.pollInterval,
      Duration.minutes(wait).milliseconds
    );
    yield* bulkQueryPageRecords(
      job as unknown as BulkQueryResultJob,
      maxRecords
    );
  } catch (error) {
    job.delete().catch(() => undefined);
    throw error;
  }
}

export async function* bulkQueryStream(
  conn: Connection,
  query: string,
  options?: QueryOptions
): AsyncGenerator<Record> {
  yield* bulkQueryRecords(conn, query, options, BULK_QUERY_PAGE_SIZE);
}

export async function bulkQuery(
  conn: Connection,
  query: string,
  options?: QueryOptions
): Promise<Record[]> {
  return collectRecords(bulkQueryRecords(conn, query, options));
}

export function bulkLoad(
  conn: Connection,
  sobject: string,
  operation: IngestOperation,
  rows: Record[],
  options?: BulkOptions
): Promise<BulkResult> {
  const {
    batchSize = 10000,
    wait,
    failureLimit,
    onBatchResult,
    ...jobOptions
  } = options || {};
  const job = conn.bulk.createJob(sobject, operation, jobOptions as JobOptions);

  const fetchResults = async (records: BulkIngestBatchResult) => ({
    job: await job.check(),
    batches: await job.list(),
    records,
  });

  const executeBatch = (batchRows: Record[]) =>
    new Promise((resolve, reject) => {
      const batch = job.createBatch();

      batch.on('error', (e) => {
        if (e.message.startsWith('Polling time out')) job.emit('error', e);
        reject(e);
      });

      batch.on('queue', () => {
        batch
          .check()
          .then((result) => {
            if (result.state === 'Failed') {
              reject(result.stateMessage);
            } else if (wait) {
              batch.poll(5000, wait * 60000);
            } else {
              fetchResults([]).then(resolve).catch(reject);
            }
          })
          .catch(reject);
      });

      batch.on('response', resolve);

      batch.execute(batchRows);
    });

  return new Promise(async (resolve, reject) => {
    job.on('error', reject);

    try {
      const results = await Promise.all(
        utils.chunk(rows, batchSize).map(executeBatch)
      );
      resolve(await fetchResults(results.flat() as BulkIngestBatchResult));
    } catch (e) {
      reject(e);
    } finally {
      await job.close();
    }
  });
}

const MAX_PENDING_BATCHES = 5;

export async function bulkLoadStream(
  conn: Connection,
  sobject: string,
  operation: IngestOperation,
  rows: AsyncIterable<Record>,
  options?: BulkOptions
): Promise<BulkResult> {
  const reportFailures = options?.failureLimit !== undefined;
  const {
    batchSize = 10000,
    wait,
    failureLimit = Infinity,
    onBatchResult,
    ...jobOptions
  } = options || {};
  let job: ReturnType<typeof conn.bulk.createJob> | undefined;
  const failures: BulkIngestBatchResult = [];
  let failureCount = 0;
  let nextRowIndex = 0;
  let previousPublished = Promise.resolve();
  const pending = new Set<Promise<void>>();
  let batchError: unknown;
  let jobClosed = false;

  const closeJob = async () => {
    if (!job || jobClosed) return undefined;
    jobClosed = true;
    return job.close();
  };

  const executeBatch = (batchRows: Record[]) =>
    new Promise<BulkIngestBatchResult>((resolve, reject) => {
      const batch = job!.createBatch();

      batch.on('error', reject);
      batch.on('queue', () => {
        batch
          .check()
          .then((result) => {
            if (result.state === 'Failed') {
              reject(new Error(result.stateMessage));
            } else if (wait) {
              batch.poll(5000, wait * 60000);
            } else {
              resolve([]);
            }
          })
          .catch(reject);
      });
      batch.on('response', resolve);
      batch.execute(batchRows);
    });

  const submitBatch = async (batchRows: Record[], startIndex: number) => {
    let release!: () => void;
    const turn = previousPublished;
    if (onBatchResult) {
      previousPublished = new Promise<void>((resolve) => {
        release = resolve;
      });
    }
    try {
      const result = await executeBatch(batchRows);
      if (wait) {
        for (const record of result) {
          if (!record.success) {
            failureCount++;
            if (failures.length < failureLimit) failures.push(record);
          }
        }
      }
      if (onBatchResult) {
        await turn;
        await onBatchResult({ rows: batchRows, results: result, startIndex });
      }
    } finally {
      if (onBatchResult) release();
    }
  };

  const enqueueBatch = async (batchRows: Record[]) => {
    if (!job) {
      job = conn.bulk.createJob(sobject, operation, jobOptions as JobOptions);
    }

    const startIndex = nextRowIndex;
    nextRowIndex += batchRows.length;
    if (!wait) {
      await submitBatch(batchRows, startIndex);
      return;
    }

    const pendingBatch = submitBatch(batchRows, startIndex);
    pending.add(pendingBatch);
    pendingBatch.then(
      () => pending.delete(pendingBatch),
      (error: unknown) => {
        pending.delete(pendingBatch);
        batchError ??= error;
      }
    );

    if (pending.size >= MAX_PENDING_BATCHES) {
      await Promise.race(pending);
      if (batchError) throw batchError;
    }
  };

  try {
    let batchRows: Record[] = [];
    for await (const row of rows) {
      batchRows.push(row);
      if (batchRows.length === batchSize) {
        await enqueueBatch(batchRows);
        batchRows = [];
      }
    }
    if (batchRows.length) await enqueueBatch(batchRows);

    await Promise.all(pending);
    if (batchError) throw batchError;

    if (!job) return undefined;
    return {
      job: await closeJob(),
      records: failures,
      ...(reportFailures
        ? {
            failureCount,
            failuresTruncated: failureCount > failures.length,
          }
        : {}),
    };
  } catch (error) {
    await Promise.allSettled(pending);
    throw error;
  } finally {
    await closeJob();
  }
}

const csvFlags = CsvConvertCommand.flags;

function createCsvWriter(file: string) {
  const formatter = format({ headers: true, writeBOM: true });
  const done = pipeline(formatter, fs.createWriteStream(file));
  let writeError: Error | undefined;
  done.catch((error: Error) => {
    writeError = error;
  });
  return {
    async write(row: JsonMap) {
      if (writeError) throw writeError;
      if (!formatter.write(row)) await once(formatter, 'drain');
      if (writeError) throw writeError;
    },
    async close() {
      formatter.end();
      await done;
    },
    async abort() {
      formatter.destroy();
      await done.catch(() => undefined);
    },
  };
}

async function saveCsvStream(file: string, rows: AsyncIterable<Record>) {
  const writer = createCsvWriter(file);
  try {
    for await (const row of rows) await writer.write(row);
    await writer.close();
  } catch (error) {
    await writer.abort();
    throw error;
  }
}

export function commonFlags(operation: IngestOperation) {
  return {
    sobject: Flags.string({
      char: 's',
      required: true,
      summary: messages.getMessage('flags.sobject.summary', [operation]),
    }),
    // csv settings
    'csv-file': Flags.string({
      char: 'f',
      required: true,
      summary: messages.getMessage('flags.csv-file.summary', [operation]),
      aliases: ['csvfile'],
      deprecateAliases: true,
    }),
    'result-file': Flags.string({
      char: 'r',
      summary: messages.getMessage('flags.result-file.summary', [operation]),
      aliases: ['resultfile'],
      deprecateAliases: true,
    }),
    encoding: csvFlags.encoding,
    delimiter: csvFlags.delimiter,
    quote: csvFlags.quote,
    'skip-lines': csvFlags['skip-lines'],
    trim: csvFlags.trim,
    mapping: csvFlags.mapping,
    converter: csvFlags.converter,
    'set-null': Flags.boolean({
      summary: messages.getMessage('flags.set-null.summary', [operation]),
      aliases: ['setnull'],
      deprecateAliases: true,
    }),
    'convert-only': Flags.boolean({
      summary: messages.getMessage('flags.convert-only.summary', [operation]),
      aliases: ['convertonly'],
      deprecateAliases: true,
    }),
    // job settings
    'concurrency-mode': Flags.string({
      default: 'Parallel',
      summary: messages.getMessage('flags.concurrency-mode.summary'),
      options: ['Serial', 'Parallel'],
      aliases: ['concurrencymode'],
      deprecateAliases: true,
    }),
    'assignment-rule-id': Flags.string({
      summary: messages.getMessage('flags.assignment-rule-id.summary'),
      aliases: ['assignmentruleid'],
      deprecateAliases: true,
    }),
    'batch-size': Flags.integer({
      min: 1,
      max: 10000,
      default: 10000,
      summary: messages.getMessage('flags.batch-size.summary'),
      aliases: ['batchsize'],
      deprecateAliases: true,
    }),
    wait: Flags.integer({
      char: 'w',
      min: 0,
      summary: messages.getMessage('flags.wait.summary'),
    }),
    'target-org': Flags.requiredOrg(),
    'api-version': Flags.orgApiVersion(),
  };
}

export abstract class BulkCommand extends CsvCommand<BulkResult> {
  public static description = messages.getMessage('description');

  public static requiresProject = false;

  protected abstract operation: IngestOperation;

  public async run(): Promise<BulkResult> {
    const { flags } = await this.parse();
    this.org = flags['target-org'];
    const conn = this.org!.getConnection(flags['api-version']);
    this.conn = conn;
    const { sobject, 'csv-file': csvfile } = flags;

    const fieldTypes = await this.getFieldTypes(conn, sobject);

    const conversionOptions: CsvConvertOptions = {
      input: csvfile,
      encoding: flags.encoding,
      delimiter: flags.delimiter,
      quote: flags.quote,
      skiplines: flags['skip-lines'],
      trim: flags.trim,
      setnull: flags['set-null'],
      mapping: flags.mapping,
      converter: flags.converter,
      fieldTypes,
    };

    this.spinner.start('Processing csv');
    try {
      const prepared = await prepareCsvConversion(this, conversionOptions);
      if (prepared.script.finish) {
        return await this.runBuffered(
          conn,
          sobject,
          csvfile,
          flags,
          conversionOptions,
          prepared
        );
      }

      const rows = this.parseCsvStream(csvfile, prepared.parseOptions);
      if (flags['convert-only']) {
        const base = path.basename(csvfile, path.extname(csvfile));
        await saveCsvStream(
          path.join(path.dirname(csvfile), base + '.converted.csv'),
          rows
        );
        this.spinner.stop();
        return undefined;
      }

      this.spinner.stop();
      this.spinner.start(`Bulk ${this.operation}`);
      const writer = flags['result-file']
        ? createCsvWriter(flags['result-file'])
        : undefined;
      const batchErrors: BatchError[] = [];
      try {
        const result = await this.bulkLoadStream(
          conn,
          sobject,
          this.operation,
          rows,
          {
            extIdField: flags['external-id'],
            concurrencyMode: flags['concurrency-mode'],
            assignmentRuleId: flags['assignment-rule-id'],
            batchSize: flags['batch-size'],
            wait: flags.wait,
            failureLimit: 100,
            onBatchResult: async ({ rows: batchRows, results, startIndex }) => {
              for (const [index, data] of batchRows.entries()) {
                const { id, errors } = results[index] ?? {};
                const message = errors?.join(', ');
                if (message && batchErrors.length < 100) {
                  batchErrors.push({
                    line: startIndex + index + 2,
                    message,
                    data,
                  });
                }
                if (writer) {
                  await writer.write(
                    flags.wait
                      ? { ...data, Id: id ?? undefined, Errors: message }
                      : data
                  );
                }
              }
            },
          }
        );
        await writer?.close();
        if (!result) {
          this.spinner.stop('no records');
          return undefined;
        }
        if (flags.wait) {
          this.spinner.stop(
            `${result.job?.numberRecordsProcessed} processed, ${result.failureCount} failed.`
          );
          if (batchErrors.length) {
            result.errors = batchErrors;
            this.styledHeader('Error details');
            this.table({ data: batchErrors, columns: ['line', 'message'] });
            if (result.failuresTruncated) {
              this.logToStderr(
                `Showing first 100 of ${result.failureCount} failures.`
              );
            }
          }
        } else {
          this.spinner.stop();
          this.log(
            messages.getMessage('asyncJob', [
              this.config.bin,
              conn.getUsername(),
              result.job?.id,
            ])
          );
        }
        return result;
      } catch (error) {
        await writer?.abort();
        throw error;
      }
    } catch (e) {
      this.spinner.stop('error');
      throw e;
    }
  }

  private async runBuffered(
    conn: Connection,
    sobject: string,
    csvfile: string,
    flags: any,
    conversionOptions: CsvConvertOptions,
    prepared: Awaited<ReturnType<typeof prepareCsvConversion>>
  ): Promise<BulkResult> {
    let rows = await convertCsv(this, conversionOptions, prepared);

    this.spinner.stop();

    if (flags['convert-only']) {
      const base = path.basename(csvfile, path.extname(csvfile));
      await this.saveCsv(
        path.join(path.dirname(csvfile), base + '.converted.csv'),
        rows
      );
      return;
    }

    this.spinner.start(`Bulk ${this.operation}`);
    const result = await this.bulkLoad(conn, sobject, this.operation, rows, {
      extIdField: flags['external-id'],
      concurrencyMode: flags['concurrency-mode'],
      assignmentRuleId: flags['assignment-rule-id'],
      batchSize: flags['batch-size'],
      wait: flags.wait,
    });
    if (!result) return;

    const batchErrors: BatchError[] = [];
    if (flags.wait) {
      const { numberRecordsProcessed, numberRecordsFailed } =
        result.job as unknown as JsonMap;
      this.spinner.stop(
        `${numberRecordsProcessed} processed, ${numberRecordsFailed} failed.`
      );

      rows = rows.map((data, i) => {
        const { id, errors } = result.records[i] || {};
        const message = errors?.join(', ');
        if (message) {
          batchErrors.push({ line: i + 2, message, data });
        }
        return { ...data, Id: id, Errors: message };
      });

      if (batchErrors.length) {
        result.errors = batchErrors;
        this.styledHeader('Error details');
        this.table({
          data: batchErrors,
          columns: ['line', 'message'],
        });
      }
    } else {
      this.spinner.stop();
      this.log(
        messages.getMessage('asyncJob', [
          this.config.bin,
          conn.getUsername(),
          result.job?.id,
        ])
      );
    }

    if (flags['result-file']) await this.saveCsv(flags['result-file'], rows);

    return result;
  }

  protected bulkLoad(
    conn: Connection,
    sobject: string,
    op: IngestOperation,
    rows: JsonMap[],
    options?: BulkOptions
  ) {
    return bulkLoad(conn, sobject, op, rows, options);
  }

  protected bulkLoadStream(
    conn: Connection,
    sobject: string,
    op: IngestOperation,
    rows: AsyncIterable<Record>,
    options?: BulkOptions
  ) {
    return bulkLoadStream(conn, sobject, op, rows, options);
  }

  protected async getFieldTypes(conn: Connection, sobject: string) {
    const objectInfo = await conn.describe(sobject);
    return objectInfo.fields.reduce(
      (info, { name, type }) => Object.assign(info, { [name]: type }),
      {}
    );
  }
}
