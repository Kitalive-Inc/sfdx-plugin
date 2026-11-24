import { pipeline } from 'node:stream/promises';
import { Messages, SFDX_HTTP_HEADERS } from '@salesforce/core';
import { EnvHttpProxyAgent, fetch } from 'undici';
import { ServerCommand } from '../../../server.js';
import { getScriptDir } from '../../../utils.js';

Messages.importMessagesDirectoryFromMetaUrl(import.meta.url);
const messages = Messages.loadMessages(
  '@kitalive/sfdx-plugin',
  'graphql.editor'
);

export default class GraphqlEditor extends ServerCommand {
  public static readonly summary = messages.getMessage('summary');
  public static readonly description = messages.getMessage('description');
  public static readonly examples = messages.getMessages('examples');

  public static readonly flags = ServerCommand.flags;

  public async run(): Promise<void> {
    const { flags } = await this.parse(GraphqlEditor);
    const conn = flags['target-org'].getConnection(flags['api-version']);

    const endpoint = `/services/data/v${conn.version}/graphql`;
    const dispatcher = new EnvHttpProxyAgent();
    this.serve(flags, (app) => {
      app.get('/', (req, res) => {
        res.sendFile('index.html', {
          root: getScriptDir(import.meta.url) + '/../../../../public/graphql',
        });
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
