import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { pipeline } from 'node:stream/promises';
import { Messages } from '@salesforce/core';
import { Flags } from '@salesforce/sf-plugins-core';
import { EnvHttpProxyAgent } from 'undici';
import { requestGraphql } from '../../../graphql.js';
import { ServerCommand } from '../../../server.js';

Messages.importMessagesDirectoryFromMetaUrl(import.meta.url);
const messages = Messages.loadMessages(
  '@kitalive/sfdx-plugin',
  'graphql.editor'
);

export default class GraphqlEditor extends ServerCommand {
  public static readonly summary = messages.getMessage('summary');
  public static readonly description = messages.getMessage('description');
  public static readonly examples = messages.getMessages('examples');

  public static readonly flags = {
    ...ServerCommand.flags,
    'no-introspection': Flags.boolean({
      summary: messages.getMessage('flags.no-introspection.summary'),
    }),
    'schema-file': Flags.file({
      exists: true,
      exclusive: ['no-introspection'],
      summary: messages.getMessage('flags.schema-file.summary'),
    }),
  };

  public async run(): Promise<void> {
    const { flags } = await this.parse(GraphqlEditor);
    const conn = flags['target-org'].getConnection(flags['api-version']);
    const schemaFile = flags['schema-file'] && resolve(flags['schema-file']);
    const template = await readFile(
      new URL('../../../../public/graphql/index.html', import.meta.url),
      'utf8'
    );
    const html = template.replace(
      '__AUTO_INTROSPECTION__',
      String(!flags['no-introspection'])
    );

    const dispatcher = new EnvHttpProxyAgent();
    this.serve(flags, (app) => {
      app.get('/', (req, res) => {
        res.type('html').send(html);
      });

      app.post('/api/graphql', async (req, res, next) => {
        const body = req.body as { operationName?: string } | undefined;
        // GraphiQL uses this operation name when fetching the editor schema.
        if (schemaFile && body?.operationName === 'IntrospectionQuery') {
          res
            .type('json')
            .set('Cache-Control', 'no-store')
            .sendFile(
              schemaFile,
              { dotfiles: 'allow', cacheControl: false },
              (error) => {
                if (!error) return;
                if (res.headersSent) {
                  next(error);
                  return;
                }
                res.status(500).json({
                  errors: [
                    { message: messages.getMessage('error.schema-file') },
                  ],
                });
              }
            );
          return;
        }

        const abort = new AbortController();
        res.once('close', () => abort.abort());
        try {
          const response = await requestGraphql(
            conn,
            dispatcher,
            JSON.stringify(body),
            abort.signal
          );

          res.status(response.status).type('json');
          if (response.body) {
            // Forward large introspection results without buffering them.
            await pipeline(response.body, res);
          } else {
            res.end();
          }
        } catch (error) {
          if (!abort.signal.aborted) {
            throw error;
          }
        }
      });
    });
  }
}
