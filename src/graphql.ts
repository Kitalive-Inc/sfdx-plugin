import { SFDX_HTTP_HEADERS, type Connection } from '@salesforce/core';
import { fetch, type Dispatcher } from 'undici';

export async function requestGraphql(
  conn: Connection,
  dispatcher: Dispatcher,
  body?: string,
  signal?: AbortSignal
) {
  const request = async () =>
    fetch(
      new URL(`/services/data/v${conn.version}/graphql`, conn.instanceUrl),
      {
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
        signal,
      }
    );

  const response = await request();
  if (response.status !== 401) {
    return response;
  }

  await response.body?.cancel();
  await conn.refreshAuth();
  return request();
}
