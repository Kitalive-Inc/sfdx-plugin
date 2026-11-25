import { readFile } from 'node:fs/promises';
import { pipeline } from 'node:stream/promises';
import { Messages, SFDX_HTTP_HEADERS } from '@salesforce/core';
import { Flags } from '@salesforce/sf-plugins-core';
import { EnvHttpProxyAgent, fetch } from 'undici';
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
  };

  public async run(): Promise<void> {
    const { flags } = await this.parse(GraphqlEditor);
    const conn = flags['target-org'].getConnection(flags['api-version']);
    const template = await readFile(
      new URL('../../../../public/graphql/index.html', import.meta.url),
      'utf8'
    );
    const html = template.replace(
      '__AUTO_INTROSPECTION__',
      String(!flags['no-introspection'])
    );

    const endpoint = `/services/data/v${conn.version}/graphql`;
    const dispatcher = new EnvHttpProxyAgent();
    this.serve(flags, (app) => {
      app.get('/', (req, res) => {
        res.type('html').send(html);
      });

      app.post('/api/graphql', async (req, res) => {
        const abort = new AbortController();
        res.once('close', () => abort.abort());
        const body = JSON.stringify(req.body);
        const request = async () =>
          fetch(new URL(endpoint, conn.instanceUrl), {
            method: 'POST',
            redirect: 'error',
            dispatcher,
            headers: {
              ...SFDX_HTTP_HEADERS,
              Authorization: `Bearer ${conn.accessToken}`,
              // Preserve GraphQL literals in introspection default values.
              'X-Chatter-Entity-Encoding': 'false',
            },
            body,
            signal: abort.signal,
          });

        try {
          let response = await request();
          if (response.status === 401) {
            await response.body?.cancel();
            await conn.refreshAuth();
            response = await request();
          }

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
