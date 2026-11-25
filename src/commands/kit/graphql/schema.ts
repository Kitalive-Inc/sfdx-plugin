import { createWriteStream } from 'node:fs';
import { resolve } from 'node:path';
import { pipeline } from 'node:stream/promises';
import { Messages } from '@salesforce/core';
import { Flags, SfCommand } from '@salesforce/sf-plugins-core';
import { getIntrospectionQuery } from 'graphql';
import { EnvHttpProxyAgent } from 'undici';
import { requestGraphql } from '../../../graphql.js';

Messages.importMessagesDirectoryFromMetaUrl(import.meta.url);
const messages = Messages.loadMessages(
  '@kitalive/sfdx-plugin',
  'graphql.schema'
);

export default class GraphqlSchema extends SfCommand<{ path: string }> {
  public static readonly summary = messages.getMessage('summary');
  public static readonly description = messages.getMessage('description');
  public static readonly examples = messages.getMessages('examples');

  public static readonly flags = {
    'target-org': Flags.requiredOrg(),
    'api-version': Flags.orgApiVersion(),
    'output-file': Flags.file({
      char: 'f',
      required: true,
      summary: messages.getMessage('flags.output-file.summary'),
    }),
  };

  public async run(): Promise<{ path: string }> {
    const { flags } = await this.parse(GraphqlSchema);
    const conn = flags['target-org'].getConnection(flags['api-version']);
    const path = resolve(flags['output-file']);
    const dispatcher = new EnvHttpProxyAgent();

    try {
      const response = await requestGraphql(
        conn,
        dispatcher,
        JSON.stringify({
          query: getIntrospectionQuery(),
          operationName: 'IntrospectionQuery',
        })
      );
      if (!response.ok || !response.body) {
        await response.body?.cancel();
        throw messages.createError('error.download', [response.status]);
      }

      await pipeline(response.body, createWriteStream(path, { mode: 0o600 }));
    } finally {
      await dispatcher.close();
    }

    this.log(`Saved GraphQL schema to ${path}`);
    return { path };
  }
}
